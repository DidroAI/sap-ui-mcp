/**
 * A table whose rows have not come reads as empty: "No data" taken for the answer cost three other methods MD-02
 * (Sales Areas) and MD-04 (Plants) in the 2026-12-08 comparison. The view says when a table is still loading (busy,
 * or its OData request out) or not bound yet by an object page's lazy section, instead of "(0 rows)"; the idle wait
 * counts a table that is busy at once (its busy indicator shows only after a delay); and a look waits briefly for
 * the tables on screen that are not there yet. Synthetic UI5 (fiori-fixtures) and a fake launchpad tab; no SAP. On
 * the fake clock: the waits take no real time, and a time measured is the one the code took by its own timers, so
 * the upper bounds hold on a loaded machine too.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { ChromeTab } from "../../../src/surfaces/browser/chrome.js";
import type { SessionInfo } from "../../../src/core/types.js";
import { FioriDriver } from "../../../src/surfaces/fiori/driver.js";
import { useFakeClock } from "../../helpers/advancing-fake-clock.js";
import { FakeControl, type FakeEl, installPage, removePage } from "../../helpers/fiori-fixtures.js";
import { ui5Idle, ui5TablesLoading } from "../../../src/surfaces/fiori/page/idle.js";
import { ui5Look } from "../../../src/surfaces/fiori/page/look.js";

afterEach(removePage);
useFakeClock();
// A press another test file made on this global less than 1.5 s ago would hold the idle waits here (page/idle.ts inActHold).
beforeEach(() => {
  delete (globalThis as { __sapMcpInput?: unknown }).__sapMcpInput;
});

const LOADING = "(loading: its rows are not read yet; look again)";
const UNLOADED = "(rows not loaded yet: select its section)";

interface TableSpec {
  id?: string;
  busy?: () => boolean;
  /** The binding of its items: absent when not bound. */
  binding?: { getLength: () => number; bPendingRequest?: boolean };
  context?: boolean;
  parent?: FakeControl;
  items?: FakeControl[];
}

function table(t: TableSpec = {}): FakeControl {
  const col = new FakeControl({ type: "sap.m.Column", id: `${t.id ?? "app--plants"}-col`, methods: { getHeader: () => ({ getText: () => "Plant" }) } as never });
  return new FakeControl({
    type: "sap.m.Table",
    id: t.id ?? "app--to_Plant::LineItem::responsiveTable",
    isA: ["sap.m.Table", "sap.m.ListBase"],
    ...(t.parent ? { parent: t.parent } : {}),
    methods: {
      getBusy: t.busy ?? (() => false),
      getBinding: (name: string) => (name === "items" ? t.binding : undefined),
      getBindingContext: () => (t.context === false ? undefined : { getPath: () => "/C_Product('P1')" }),
      getItems: () => t.items ?? [],
      getColumns: () => [col],
      getMode: () => "None",
    } as never,
  });
}

const subSection = () => new FakeControl({ type: "sap.uxap.ObjectPageSubSection", id: "app--to_Plant::SubSection", props: { title: "Plants" } });
const smartTable = (busy: boolean, parent?: FakeControl) =>
  new FakeControl({ type: "sap.ui.comp.smarttable.SmartTable", id: "app--to_Plant::Table", ...(parent ? { parent } : {}), methods: { getBusy: () => busy } as never });

/** The fixture's document, with these controls' elements as the page's lists and tables. */
function withTables(tables: FakeControl[]): void {
  const doc = (globalThis as unknown as { document: { querySelectorAll: (s: string) => unknown[] } }).document;
  const base = doc.querySelectorAll;
  doc.querySelectorAll = (s: string) => (s === ".sapMList, .sapUiTable" ? tables.map((t) => t.dom) : base(s));
}

const tableLine = (view: string) => view.split("\n").find((l) => l.includes("Table #")) ?? "";

describe("the view says a table's rows have not come", () => {
  test("busy: loading, not (0 rows)", () => {
    installPage([table({ busy: () => true, binding: { getLength: () => 0 } })]);
    const line = tableLine(ui5Look({ compact: true }));
    expect(line).toContain(LOADING);
    expect(line).not.toContain("(0 rows)");
  });

  test("its OData request is out (V2 binding), the table not marked busy yet: loading", () => {
    installPage([table({ binding: { getLength: () => 0, bPendingRequest: true } })]);
    expect(tableLine(ui5Look({ compact: true }))).toContain(LOADING);
  });

  test("its smart table is busy: loading", () => {
    const st = smartTable(true);
    installPage([st, table({ parent: st, binding: { getLength: () => 0 } })]);
    expect(tableLine(ui5Look({ compact: true }))).toContain(LOADING);
  });

  test("an object page's lazy section has not bound it (no binding, no context): not loaded yet", () => {
    const sub = subSection();
    const st = smartTable(false, sub);
    installPage([sub, st, table({ parent: st, context: false })]);
    const line = tableLine(ui5Look({ compact: true }));
    expect(line).toContain(UNLOADED);
    expect(line).not.toContain(LOADING);
  });

  test("loaded and empty: (0 rows), as before; loaded with rows: their count", () => {
    installPage([table({ binding: { getLength: () => 0 } })]);
    expect(tableLine(ui5Look({ compact: true }))).toContain("(0 rows)");
    removePage();
    installPage([table({ binding: { getLength: () => 2 } })]);
    const line = tableLine(ui5Look({ compact: true }));
    expect(line).toContain("(2 rows)");
    expect(line).not.toContain("loading");
  });

  test("an empty list that has its context (an upload list), or a table outside an object page: no note", () => {
    const sub = subSection();
    installPage([sub, table({ parent: sub })]);
    expect(tableLine(ui5Look({ compact: true }))).not.toContain("not loaded");
    removePage();
    installPage([table({ context: false })]);
    expect(tableLine(ui5Look({ compact: true }))).not.toContain("not loaded");
  });

  test("read alone with rows: the note comes first", () => {
    installPage([table({ id: "app--plants", busy: () => true, binding: { getLength: () => 0 } })]);
    const r = ui5Look({ compact: true, id: "app--plants", rows: { from: 0, to: 9 } });
    expect(r.split("\n")[1]).toBe("NOTE the table is still loading: its rows are not read yet; read it again.");
  });
});

describe("the idle wait counts a busy table at once", () => {
  test("a table busy for 600 ms (no busy indicator drawn yet) is waited for", async () => {
    const until = Date.now() + 600;
    const t = table({ busy: () => Date.now() < until, binding: { getLength: () => 0 } });
    installPage([t]);
    const g = globalThis as unknown as { sap: { ui: { require: (n: string) => unknown } } };
    const base = g.sap.ui.require;
    g.sap.ui.require = (n: string) => (n === "sap/ui/core/Component" ? { registry: { all: () => ({}) } } : base(n));
    withTables([t]);
    const t0 = Date.now();
    expect(await ui5Idle({ timeoutMs: 5000, recordReplay: false })).toStartWith("idle (busy state");
    expect(Date.now() - t0).toBeGreaterThanOrEqual(600);
  });

  test("a table that is not busy does not hold the wait", async () => {
    const t = table({ binding: { getLength: () => 3 } });
    installPage([t]);
    const g = globalThis as unknown as { sap: { ui: { require: (n: string) => unknown } } };
    const base = g.sap.ui.require;
    g.sap.ui.require = (n: string) => (n === "sap/ui/core/Component" ? { registry: { all: () => ({}) } } : base(n));
    withTables([t]);
    const t0 = Date.now();
    await ui5Idle({ timeoutMs: 5000, recordReplay: false });
    expect(Date.now() - t0).toBeLessThan(1000);
  });
});

describe("ui5TablesLoading: the tables on screen whose rows have not come", () => {
  test("loading and not-bound-yet tables are named; a loaded one is not", () => {
    const sub = subSection();
    const loading = table({ id: "app--a", busy: () => true, binding: { getLength: () => 0 } });
    const lazy = table({ id: "app--b", parent: sub, context: false });
    const done = table({ id: "app--c", binding: { getLength: () => 4 } });
    installPage([sub, loading, lazy, done]);
    withTables([loading, lazy, done]);
    expect(ui5TablesLoading()).toEqual(["app--a", "app--b"]);
  });

  test("a table below the screen, or under an object page's sticky title, is not waited for", () => {
    const opl = new FakeControl({ type: "sap.uxap.ObjectPageLayout", id: "app--objectPage" });
    const sub = subSection();
    sub.spec.parent = opl;
    const under = table({ id: "app--under", parent: sub, context: false });
    const below = table({ id: "app--below", parent: sub, context: false });
    const shown = table({ id: "app--shown", parent: sub, context: false });
    const rect = (top: number, bottom: number) => ({ width: 1000, height: bottom - top, top, bottom, left: 0, right: 1000 });
    (under.dom as FakeEl).getBoundingClientRect = () => rect(100, 180);
    (below.dom as FakeEl).getBoundingClientRect = () => rect(1200, 1400);
    (shown.dom as FakeEl).getBoundingClientRect = () => rect(300, 500);
    // The page's root: its sticky title (0-200) over the scrolling wrapper (0-900).
    const wrapper = { classList: { contains: (c: string) => c === "sapUxAPObjectPageWrapper" }, getBoundingClientRect: () => rect(0, 900) };
    const title = { classList: { contains: () => false }, getBoundingClientRect: () => rect(0, 200) };
    (opl.dom as unknown as { children: unknown[] }).children = [title, wrapper];
    installPage([opl, sub, under, below, shown]);
    withTables([under, below, shown]);
    expect(ui5TablesLoading()).toEqual(["app--shown"]);
  });
});

describe("a look waits briefly for tables on screen whose rows have not come", () => {
  const INFO: SessionInfo = { id: "chrome:T1", surface: "fiori", where: "tab", transaction: "Product-manage" };
  function tab(loading: () => string[], ran: string[]): ChromeTab {
    const frame = {
      isDetached: () => false,
      url: () => "https://host/sap/bc/ui2/flp",
      evaluate: async (fn: (...a: unknown[]) => unknown) => {
        ran.push(fn.name || "inline");
        if (fn.name === "ui5TablesLoading") return loading();
        if (fn.name === "ui5Idle") return "idle (busy state, 1 ms)";
        if (fn.name === "ui5Look") return "PAGE Product\nTable #plants columns: Plant (2 rows)";
        if (fn.name === "ui5Info") return { ui5: true, launchpad: true, intent: "Product-manage", title: "Product" };
        if (fn.name === "ui5Logon") return false;
        return fn.name ? undefined : "ui5";
      },
      waitForLoadState: async () => {},
    };
    const page = {
      frames: () => [frame],
      mainFrame: () => frame,
      url: () => "https://host/sap/bc/ui2/flp",
      title: async () => "Product",
      waitForTimeout: (ms: number) => new Promise((r) => setTimeout(r, ms)),
      waitForLoadState: async () => {},
    };
    return { id: "T1", title: "Product", url: page.url(), page } as unknown as ChromeTab;
  }

  test("the table loads after two polls: the view is read once it has", async () => {
    const ran: string[] = [];
    const answers = [["app--plants"], ["app--plants"], []];
    const d = new FioriDriver(tab(() => answers.shift() ?? [], ran), INFO, 1, { recordReplay: false, idleTimeoutMs: 1000 });
    const view = await d.look({ compact: true });
    expect(view).toContain("(2 rows)");
    expect(ran.filter((x) => x === "ui5TablesLoading")).toHaveLength(3);
    expect(ran.lastIndexOf("ui5TablesLoading")).toBeLessThan(ran.indexOf("ui5Look"));
  });

  test("nothing loading: one check, no wait", async () => {
    const ran: string[] = [];
    const d = new FioriDriver(tab(() => [], ran), INFO, 1, { recordReplay: false, idleTimeoutMs: 1000 });
    const t0 = Date.now();
    await d.look({ compact: true });
    expect(ran.filter((x) => x === "ui5TablesLoading")).toHaveLength(1);
    expect(Date.now() - t0).toBeLessThan(1500);
  });

  test("a table that never loads: waited for about 3 s, then the view is read", async () => {
    const ran: string[] = [];
    const d = new FioriDriver(tab(() => ["app--plants"], ran), INFO, 1, { recordReplay: false, idleTimeoutMs: 1000 });
    const t0 = Date.now();
    await d.look({ compact: true });
    const took = Date.now() - t0;
    expect(took).toBeGreaterThanOrEqual(3000);
    expect(took).toBeLessThan(6000);
    expect(ran).toContain("ui5Look");
  });
});
