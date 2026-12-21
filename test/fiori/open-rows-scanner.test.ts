/**
 * Fiori, from the bench of 2026-12-06: "app" on a look or alone opens the app (INV-01, MD-03: {app, look} answered the
 * Home page); select with a table's id and "row" acts on that row (FIN-04: "a popup may be open" with none open); the
 * "Scan a Barcode" dialog an Enter opens is closed, without running the app's code (INV-01, INV-08, INV-09).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { ChromeTab } from "../../src/browser/chrome.js";
import { normalizeAction } from "../../src/core/action.js";
import { decide, policyFromEnv } from "../../src/core/guard.js";
import type { Action, Assessment, SessionInfo } from "../../src/core/types.js";
import { FioriDriver, ui5RowOf as ui5RowOfReal } from "../../src/fiori/driver.js";
import { assessAction } from "../../src/fiori/risk.js";
import { ui5CloseScanner, ui5Control } from "../../src/fiori/ui5.js";
import { createServer } from "../../src/server.js";
import { FakeSurface } from "../helpers/fakes.js";
import { FakeControl, installPage, removePage } from "../helpers/fiori-fixtures.js";

const INFO: SessionInfo = { id: "chrome:T1", surface: "fiori", where: "tab", system: "S4D", client: "100" };
/** Save (key 11) commits; everything else navigates. */
const assess = (a: Action): Assessment => (a.do === "key" && a.key === 11 ? { risk: "commit", reason: "key 11: Save" } : { risk: "navigate", reason: a.do });

async function setup(on: { surface?: "fiori" | "webgui" | "webdynpro"; transaction?: string } = {}) {
  const surface = new FakeSurface(on.surface ?? "fiori");
  surface.add({ id: "chrome:1", system: "S4D", transaction: on.transaction ?? "Shell-home" }, { assess });
  const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off" }), surfaces: [surface], pollMs: 5 });
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (args: Record<string, unknown>) => {
    const r = (await client.callTool({ name: "sap_act", arguments: args })) as { isError?: boolean; content: { text?: string }[] };
    return { error: r.isError === true, text: r.content.map((c) => c.text ?? "").join("\n") };
  };
  return { surface, call };
}

describe('sap_act with "app": the app is opened', () => {
  const OPEN = { do: "open", app: "#Material-displayStockOverview" };
  test("alone, or with a look, it opens the app instead of answering the screen it is on", async () => {
    for (const args of [{ app: OPEN.app }, { app: OPEN.app, do: "look" }, { app: OPEN.app, actions: [{ do: "look" }] }, { ...OPEN, actions: [{ do: "look" }] }]) {
      const { surface, call } = await setup();
      const r = await call(args);
      expect([args, r.error, r.text]).toEqual([args, false, expect.not.stringContaining("No action to run")]);
      expect(surface.acts()).toEqual([OPEN]);
    }
  });
  test("with a look of a control, the read comes after the open", async () => {
    const { surface, call } = await setup();
    const r = await call({ app: OPEN.app, do: "look", id: "Table", rows: "0-5" });
    expect(r.error).toBe(false);
    expect(surface.acts()).toEqual([OPEN]);
    expect(r.text).toContain("ONE Table rows 0-5");
  });
  test("with actions, or with another action, it opens the app and then runs them in one call", async () => {
    const { surface, call } = await setup();
    const set = { do: "set", id: "MaterialInput", value: "RM128" };
    expect((await call({ app: OPEN.app, actions: [set, { do: "key", key: "Enter" }] })).text).toStartWith("Ran 3 actions.");
    expect(surface.acts()).toEqual([OPEN, set, { do: "key", key: "Enter" }]);
    const again = await setup();
    await again.call({ app: OPEN.app, ...set });
    expect(again.surface.acts()).toEqual([OPEN, set]);
    // A first step that already opens the app is not doubled.
    const once = await setup();
    await once.call({ app: OPEN.app, actions: [OPEN, set] });
    expect(once.surface.acts()).toEqual([OPEN, set]);
  });
  test("the guard still judges every step: with writes off a Save after the open is refused and not run", async () => {
    for (const args of [{ app: OPEN.app, actions: [{ do: "key", key: "Save" }] }, { app: OPEN.app, do: "key", key: "Save" }]) {
      const { surface, call } = await setup();
      const r = await call(args);
      expect(r.error).toBe(true);
      expect(r.text).toContain("writes are off");
      expect(surface.acts()).toEqual([OPEN]);
      expect(surface.log.filter((l) => l.op === "assess").map((l) => l.action)).toEqual([OPEN, { do: "key", key: 11 }]);
    }
  });
  test("in Web GUI, an echoed transaction opens nothing: the actions run, a look reads", async () => {
    for (const [args, acts] of [
      [{ app: "SMEN", actions: [{ do: "key", key: "F5" }] }, [{ do: "key", key: "F5" }]],
      [{ app: "SMEN", do: "okcode", value: "/nME51N" }, [{ app: "SMEN", do: "okcode", value: "/nME51N" }]], // "app" beside one action: as before, the driver reads no app from it
      [{ app: "VA03", do: "look" }, []],
      [{ app: OPEN.app, actions: [{ do: "key", key: "F5" }] }, [{ do: "key", key: "F5" }]],
    ] as [Record<string, unknown>, Action[]][]) {
      const { surface, call } = await setup({ surface: "webgui", transaction: "SMEN" });
      const r = await call(args);
      expect([args, r.error, surface.acts()]).toEqual([args, false, acts]);
    }
  });
  test("the app on screen is not opened again, whatever page of it shows: an echo of it leaves no object page", async () => {
    for (const [args, acts] of [
      [{ app: OPEN.app }, []],
      [{ app: OPEN.app, do: "look" }, []],
      [{ app: OPEN.app.slice(1), actions: [{ do: "key", key: "Enter" }] }, [{ do: "key", key: "Enter" }]],
      // An open the agent sends itself still runs (back to the app's first page).
      [OPEN, [OPEN]],
    ] as [Record<string, unknown>, Action[]][]) {
      const { surface, call } = await setup({ transaction: OPEN.app.slice(1) });
      const r = await call(args);
      expect([args, r.error, surface.acts()]).toEqual([args, false, acts]);
    }
  });
  test("in a Web Dynpro tab, another app beside actions is opened first; the app on screen is not", async () => {
    const other = await setup({ surface: "webdynpro", transaction: "/SCMTMS/FRE_ORDER" });
    await other.call({ app: "/SCMTMS/TOR_OVERVIEW", actions: [{ do: "key", key: "Enter" }] });
    expect(other.surface.acts()).toEqual([{ do: "open", app: "/SCMTMS/TOR_OVERVIEW" }, { do: "key", key: "Enter" }]);
    const same = await setup({ surface: "webdynpro", transaction: "/SCMTMS/FRE_ORDER" });
    await same.call({ app: "/scmtms/fre_order", actions: [{ do: "key", key: "Enter" }] });
    expect(same.surface.acts()).toEqual([{ do: "key", key: "Enter" }]);
  });
  test('an action without "do" is answered with an example, not the list of verbs', async () => {
    const { call } = await setup();
    const r = await call({ id: "X", value: "1" });
    expect(r.error).toBe(true);
    expect(r.text).toContain('An action needs "do", e.g. {"do":"set"');
    expect(r.text).not.toContain("tree, grid, toolbar");
  });
});

/** A launchpad tab whose frame answers each in-page function by name (`answer` may look at the argument). */
function shellTab(answer: (name: string, arg: unknown) => unknown, ran: { fn: string; arg?: unknown }[], keys: string[]): ChromeTab {
  const frame = {
    isDetached: () => false,
    url: () => "https://host/sap/bc/ui2/flp",
    evaluate: async (fn: (...a: unknown[]) => unknown, arg?: unknown) => {
      ran.push({ fn: fn.name || "inline", arg });
      const a = answer(fn.name, arg);
      if (a !== undefined) return a;
      if (fn.name === "ui5Idle") return "idle (busy state, 1 ms)";
      if (fn.name === "ui5Logon") return false;
      return fn.name ? undefined : "ui5";
    },
    waitForLoadState: async () => {},
    locator: () => ({ first: () => ({ click: async () => Promise.reject(new Error("locator.click: Timeout 8000ms exceeded.")) }) }),
  };
  const page = {
    frames: () => [frame],
    mainFrame: () => frame,
    url: () => "https://host/sap/bc/ui2/flp",
    title: async () => "Manage Supplier Line Items",
    keyboard: { press: async (k: string) => void keys.push(k) },
    waitForTimeout: async () => {},
    waitForLoadState: async () => {},
  };
  return { id: "T1", title: "Home", url: page.url(), page } as unknown as ChromeTab;
}
const driver = (answer: (name: string, arg: unknown) => unknown) => {
  const ran: { fn: string; arg?: unknown }[] = [];
  const keys: string[] = [];
  return { d: new FioriDriver(shellTab(answer, ran, keys), INFO, 1, { recordReplay: false, idleTimeoutMs: 1000 }), ran, keys };
};

describe("fiori: a table's id with a row is that row, judged and acted on (FIN-04)", () => {
  const TABLE = "fin.ap.lineitems.display.TableItems";
  const ROW = `${TABLE}-rows-row0`;
  const row = (name: string, arg: unknown) => {
    const a = arg as { handle?: string; op?: string; row?: number } | undefined;
    if (name === "ui5RowOf") return a?.handle === TABLE ? { id: ROW } : null;
    if (name === "ui5Control" && a?.op === "facts" && a.handle === ROW)
      return { status: "FACTS", note: "", facts: { type: "sap.ui.table.Row", id: ROW, text: "17300001", handlers: ["onPostSelected"] } };
    if (name === "ui5Control" && a?.op === "facts" && a.handle === TABLE) return { status: "FACTS", note: "", facts: { type: "sap.ui.table.AnalyticalTable", id: TABLE, text: "" } };
    if (name === "ui5Control" && a?.op === "select") return { status: "DONE", note: `sap.ui.table.Row #${a.handle} selected` };
    if (name === "ui5Control" && a?.op === "facts") return { status: "FACTS", note: "" };
    return undefined;
  };
  test("select row 0 of the table selects its first row, not the table", async () => {
    const { d, ran } = driver(row);
    expect(await d.act(normalizeAction({ do: "select", id: TABLE, row: 0 }))).toStartWith(`select sap.ui.table.Row #${ROW} selected`);
    expect(ran.filter((r) => r.fn === "ui5Control").map((r) => (r.arg as { handle: string }).handle)).toEqual([ROW]);
  });
  test("a select on the table that cannot be clicked says no popup is open and how to name a row", async () => {
    const { d } = driver((name, arg) => {
      if (name === "ui5Control" && (arg as { op?: string }).op === "select") return { status: "TARGET", note: `AnalyticalTable #${TABLE}` };
      if (name === "ui5PopupOpen") return false;
      return undefined;
    });
    await expect(d.act(normalizeAction({ do: "select", id: TABLE }))).rejects.toThrow(`no popup is open; name a row: {"do":"select","id":"${TABLE}","row":0}`);
    const covered = driver((name, arg) => {
      if (name === "ui5Control" && (arg as { op?: string }).op === "click") return { status: "TARGET", note: "Button #b" };
      if (name === "ui5PopupOpen") return true;
      return undefined;
    });
    await expect(covered.d.act(normalizeAction({ do: "press", id: "b" }))).rejects.toThrow("a popup covers it; answer or close the popup first");
  });
});

describe('fiori: the "Scan a Barcode" dialog an Enter opened is closed (INV-01, INV-08, INV-09)', () => {
  test("after a key that opened it: closed, and the answer says so", async () => {
    const { d, keys, ran } = driver((name) => (name === "ui5PopupOpen" ? false : name === "ui5CloseScanner" ? "CLOSED" : undefined));
    const said = await d.act(normalizeAction({ do: "key", key: "Enter" }));
    expect(keys).toEqual(["Enter"]);
    expect(said).toContain('a "Scan a Barcode" dialog was open: closed, nothing scanned');
    expect(ran.map((r) => r.fn)).toContain("ui5CloseScanner");
  });
  test("a popup open before the key (the agent at work in the scanner, or any dialog) is left alone", async () => {
    const { d, ran } = driver((name) => (name === "ui5PopupOpen" ? true : name === "ui5CloseScanner" ? "CLOSED" : undefined));
    expect(await d.act(normalizeAction({ do: "key", key: "Enter" }))).not.toContain("Scan a Barcode");
    expect(ran.map((r) => r.fn)).not.toContain("ui5CloseScanner");
  });

  /** SAPUI5 in the page, as far as ui5CloseScanner reads it: the scanner dialog and the library. */
  type W = { window?: unknown };
  afterEach(() => {
    delete (globalThis as W).window;
  });
  function page(opts: { open?: boolean; close?: () => void; afterClose?: unknown[] }) {
    const dialog = { open: opts.open ?? true, isOpen: () => dialog.open, isA: (t: string) => t === "sap.m.Dialog", mEventRegistry: { afterClose: opts.afterClose ?? [{ fFunction: () => void 0 }] } };
    const closed: string[] = [];
    const scanner = { closeScanDialog: opts.close ?? (() => void ((dialog.open = false), closed.push("closed"))) };
    const El = { getElementById: (id: string) => (id === "sapNdcBarcodeScannerDialog" ? dialog : undefined) };
    (globalThis as W).window = {
      sap: { ui: { getCore: () => ({}), require: (n: string) => (n === "sap/ui/core/Element" ? El : n === "sap/ndc/BarcodeScanner" ? scanner : undefined) } },
    };
    return { dialog, closed };
  }
  test("closed with the library's closeScanDialog, which runs none of the app's code", () => {
    const p = page({});
    expect(ui5CloseScanner()).toBe("CLOSED");
    expect([p.closed, p.dialog.open]).toEqual([["closed"], false]);
  });
  test("kept when closing could run the app's scan handlers, or an app listens to the dialog closing", () => {
    // An SAPUI5 whose closeScanDialog hands the app a result ("cancelled").
    const handsResult = page({ close: () => void ((globalThis as unknown as { r: unknown }).r = { cancelled: true }) });
    expect(ui5CloseScanner()).toBe("KEPT");
    expect(handsResult.dialog.open).toBe(true);
    const app = page({ afterClose: [{ fFunction: () => void 0 }, { fFunction: function onScanClosed() {} }] });
    expect(ui5CloseScanner()).toBe("KEPT");
    expect(app.closed).toEqual([]);
    page({ open: false });
    expect(ui5CloseScanner()).toBe("NONE");
  });
});

describe("fiori: a row is judged with what its table listens to (an item's press fires the list's itemPress)", () => {
  afterEach(removePage);
  const off = policyFromEnv({ SAP_WRITE: "off" });
  /** A sap.m.Table that approves the item pressed, and its rows, which listen to nothing of their own. */
  function mTable() {
    const table = new FakeControl({ type: "sap.m.Table", id: "app--itemsTable", isA: ["sap.m.ListBase"], handlers: { itemPress: ["onApproveItem"] } });
    const rows = [0, 1].map((i) => new FakeControl({ type: "sap.m.ColumnListItem", id: `app--itemsTable-${i}`, isA: ["sap.m.ListItemBase"], parent: table, aggregation: "items", props: { type: "Active" } }));
    table.getItems = () => rows;
    return [table, ...rows];
  }
  /** A sap.ui.table.AnalyticalTable that posts the rows selected; its rows listen to nothing of their own. */
  function uiTable(handlers: Record<string, string[]>, rowAction?: string) {
    const table = new FakeControl({ type: "sap.ui.table.AnalyticalTable", id: "fin--TableItems", isA: ["sap.ui.table.Table"], handlers });
    const row = new FakeControl({ type: "sap.ui.table.Row", id: "fin--TableItems-rows-row0", parent: table, aggregation: "rows" });
    if (rowAction) {
      // The row's Navigation item: the one a click on the row presses (main's rule since #98).
      const item = new FakeControl({ type: "sap.ui.table.RowActionItem", id: "fin--TableItems-ra", handlers: { press: [rowAction] } });
      Object.assign(item, { getType: () => "Navigation" });
      table.getRowActionTemplate = () => ({ getItems: () => [item] });
    }
    table.getRows = () => [row];
    table.getFirstVisibleRow = () => 0;
    row.getBindingContext = () => ({});
    return [table, row];
  }
  const factsOf = (handle: string) => ui5Control({ handle, op: "facts" }).facts;

  test("an item of a sap.m.Table whose itemPress approves: commit, refused with writes off", () => {
    installPage(mTable());
    const press = normalizeAction({ do: "press", id: "app--itemsTable-0" });
    const a = assessAction(press, factsOf("app--itemsTable-0"));
    expect([a.risk, decide(off, press, a).run]).toEqual(["commit", false]);
  });
  test("a row of a sap.ui.table.Table whose cellClick, rowSelectionChange or row action posts: commit", () => {
    for (const [handlers, action] of [[{ cellClick: ["onPostItem"] }], [{ rowSelectionChange: ["onPostSelected"] }], [{}, "onReleaseItem"]] as [Record<string, string[]>, string?][]) {
      installPage(uiTable(handlers, action));
      const a = assessAction(normalizeAction({ do: "select", id: "fin--TableItems-rows-row0" }), factsOf("fin--TableItems-rows-row0"));
      expect([handlers, action, a.risk]).toEqual([handlers, action, "commit"]);
    }
  });
  test("a table that only opens or selects its rows: a press on a row still navigates", () => {
    installPage(uiTable({ cellClick: ["onCellClick"], rowSelectionChange: ["onRowSelectionChange"] }, "onNavigate"));
    expect(assessAction(normalizeAction({ do: "press", id: "fin--TableItems-rows-row0" }), factsOf("fin--TableItems-rows-row0")).risk).toBe("navigate");
    installPage(mTable().map((c) => (c.isA("sap.m.Table") ? Object.assign(c, { mEventRegistry: { itemPress: [{ fFunction: { name: "onItemPress" } }] } }) : c)));
    expect(assessAction(normalizeAction({ do: "press", id: "app--itemsTable-1" }), factsOf("app--itemsTable-1")).risk).toBe("navigate");
  });
  test("press with the table's id and row 0: judged as the row, with the table's itemPress, and refused with writes off", async () => {
    installPage(mTable());
    // The tab runs the in-page functions on the fake page; the click never comes (the guard refuses first).
    const { d } = driver((name, arg) => (name === "ui5RowOf" || name === "ui5Control" ? (name === "ui5RowOf" ? ui5RowOfReal(arg as { handle: string; row: number }) : ui5Control(arg as never)) : undefined));
    const press = normalizeAction({ do: "press", id: "app--itemsTable", row: 0 });
    const a = await d.assess(press);
    expect([a.risk, decide(off, press, a).run]).toEqual(["commit", false]);
  });
});
