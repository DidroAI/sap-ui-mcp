/**
 * Field test 2026-12-12, findings F6, F7 and F15 (synthetic: no SAP data).
 * - F6: a click on a table with "row" and "col" clicked the table, and opened whatever row was in its middle; a grid
 *   table's "rows-row0" after a scroll is another row than row 0, and no answer said which row was acted on.
 * - F7: select and dblclick on a row of a value help's grid table waited for a click that never landed, then said
 *   "a popup covers it": the row is in that popup.
 * - F15: a Web Dynpro app's address was refused in a launchpad tab ("never a URL"), and an "app" sent with a look
 *   was dropped without a word.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { ChromeTab } from "../../src/browser/chrome.js";
import { normalizeAction, wdaOfAddress } from "../../src/core/action.js";
import { asJudged, decide, listRefusal, policyFromEnv, tcodeOf } from "../../src/core/guard.js";
import type { Action, Assessment, SessionInfo } from "../../src/core/types.js";
import { FioriDriver, ui5RowOf } from "../../src/fiori/driver.js";
import { ui5Control, ui5InTopPopup, ui5Look } from "../../src/fiori/ui5.js";
import { createServer } from "../../src/server.js";
import { assessWda } from "../../src/webdynpro/assess.js";
import { WebDynproDriver } from "../../src/webdynpro/driver.js";
import type { Page } from "playwright-core";
import { FakeSurface } from "../helpers/fakes.js";
import { FakeControl, FakeEl, installPage, namedModelTreeTable, removePage } from "../helpers/fiori-fixtures.js";

afterEach(() => removePage());

/** An element that holds other elements: a row and its cells, a cell and the link in it. */
class Box extends FakeEl {
  kids: FakeEl[] = [];
  cls: string[] = [];
  rect = { width: 100, height: 20, top: 10, left: 10, bottom: 30, right: 110 };
  constructor(id: string, tag = "div", kids: FakeEl[] = []) {
    super(id, tag);
    for (const k of kids) this.add(k);
  }
  add(k: FakeEl): this {
    this.kids.push(k);
    k.parentElement = this;
    return this;
  }
  all(): FakeEl[] {
    return this.kids.flatMap((k) => [k, ...(k instanceof Box ? k.all() : [])]);
  }
  override getBoundingClientRect() {
    return this.rect;
  }
  override matches(sel: string) {
    return sel.split(",").some((s) => {
      const t = s.trim();
      if (t === this.tag) return true;
      if (t.startsWith(".")) return this.cls.includes(t.slice(1));
      const role = /^\[role='([^']+)'\]$/.exec(t)?.[1];
      return !!role && this.getAttribute("role") === role;
    });
  }
  override querySelectorAll(sel: string) {
    return this.all().filter((e) => (sel === "[data-sap-ui]" ? e.hasAttribute("data-sap-ui") : e.matches(sel)));
  }
  override querySelector(sel: string) {
    return this.querySelectorAll(sel)[0] ?? null;
  }
  override closest(sel: string): FakeEl | null {
    for (let e: FakeEl | null = this; e; e = e.parentElement) if (sel === "[data-sap-ui]" ? e.hasAttribute("data-sap-ui") : e.matches(sel)) return e;
    return null;
  }
  contains(e: FakeEl): boolean {
    for (let x: FakeEl | null = e; x; x = x.parentElement) if (x === this) return true;
    return false;
  }
}

/** A cell of plain text, as a responsive table draws one: its text in a cell of the row. */
const textCell = (id: string, text: string) => {
  const el = new Box(id, "span");
  el.innerText = text;
  const td = new Box(`${id}-td`, "td", [el]);
  return { getId: () => id, getDomRef: () => el, getText: () => text, td };
};

/** A list report's responsive table (sap.m.Table): a key column of text, and a column whose cell is a link. */
function materialDocuments() {
  const cols = ["Material Document", "Year", "Supplier"].map((t, i) => ({ getId: () => `app::List--table-col${i}`, getVisible: () => true, getHeader: () => ({ getText: () => t }) }));
  const items: FakeControl[] = [];
  const table = new FakeControl({ type: "sap.m.Table", id: "app::List--responsiveTable", isA: ["sap.m.Table", "sap.m.ListBase"], methods: { getColumns: () => cols, getItems: () => items } });
  const links: FakeControl[] = [];
  for (const [i, doc] of ["4900000001", "4900000002", "4900000003"].entries()) {
    const link = new FakeControl({ type: "sap.m.Link", id: `app::List--supplierLink-__clone${10 + i}`, isA: ["sap.m.Link"], props: { text: `Supplier ${i}` }, handlers: { press: ["onSupplier"] } });
    const linkCell = new Box(`supplierCell${i}`, "div", [Object.assign(new Box(`a${i}`, "a"), { id: link.getId() })]);
    linkCell.kids[0]?.setAttribute("data-sap-ui", link.getId());
    links.push(link);
    const texts = [textCell(`__text${i}`, doc), textCell(`__year${i}`, "2026")];
    const cells = [...texts, { getId: () => `cell-${i}`, getDomRef: () => linkCell, getText: () => `Supplier ${i}` }];
    const item = new FakeControl({ type: "sap.m.ColumnListItem", id: `app::List--responsiveTable-__clone${i}`, isA: ["sap.m.ListItemBase", "sap.m.ColumnListItem"], parent: table, methods: { getCells: () => cells, getType: () => "Navigation" } });
    // The row's element holds its cells, as UI5 draws it.
    item.dom = new Box(item.getId(), "tr", [...texts.map((t) => t.td), new Box(`linkTd${i}`, "td", [linkCell])]);
    item.dom.setAttribute("data-sap-ui", item.getId());
    items.push(item);
  }
  for (const [i, l] of links.entries()) l.spec.parent = items[i] as FakeControl;
  return { table, items, links, controls: [table, ...items, ...links] };
}

describe("F6: a table's row and column are the ones acted on, and the answer names the row", () => {
  test("row and col: a cell of text is the row's press; a cell with a link is the link; an unknown column is named", () => {
    const { controls } = materialDocuments();
    installPage(controls);
    expect(ui5RowOf({ handle: "responsiveTable", row: 1, col: "Material Document" })).toEqual({ id: "app::List--responsiveTable-__clone1", table: "app::List--responsiveTable" });
    expect(ui5RowOf({ handle: "responsiveTable", row: 2, col: "supplier" })).toEqual({ id: "app::List--supplierLink-__clone12", table: "app::List--responsiveTable" });
    // A column by its id's tail, as sap_look's "cols" takes it.
    expect(ui5RowOf({ handle: "responsiveTable", row: 0, col: "col1" })).toEqual({ id: "app::List--responsiveTable-__clone0", table: "app::List--responsiveTable" });
    expect(ui5RowOf({ handle: "responsiveTable", row: 0, col: "Plant" })).toEqual({ why: 'responsiveTable has no column "Plant"; its columns are: Material Document | Year | Supplier' });
  });

  test("a grid table scrolled: row N is the row the view numbered N, by its column too", () => {
    const { table, rows } = namedModelTreeTable("app::Obj--ItemsFacet::gridTable", 9, 4);
    installPage([table, ...rows]);
    (table.setFirstVisibleRow as (n: number) => void)(3);
    // rows-row0 shows row 3 now; row 4 is rows-row1.
    expect(ui5RowOf({ handle: "gridTable", row: 4 })).toEqual({ id: "app::Obj--ItemsFacet::gridTable-rows-row1", table: "app::Obj--ItemsFacet::gridTable" });
    expect(ui5RowOf({ handle: "gridTable", row: 4, col: "Amount" })).toEqual({ id: "app::Obj--ItemsFacet::gridTable-rows-row1", table: "app::Obj--ItemsFacet::gridTable" });
    // The view says which row each place shows; the answer of an action on it says so too.
    const view = ui5Look({ compact: true });
    expect(view).toContain("Row #row0 row 3: [ ] Node 3 | 4.00 EUR");
    expect(ui5Control({ handle: "rows-row0", op: "click" }).note).toContain("Row #row0 (row 3: Node 3 | 4.00 EUR)");
    (table.setFirstVisibleRow as (n: number) => void)(0);
    expect(ui5Look({ compact: true })).toContain("Row #row0 row: [ ] Node 0 | 1.00 EUR");
  });

  test("the answer of a press on a row of a responsive table names that row", () => {
    const { controls } = materialDocuments();
    installPage(controls);
    expect(ui5Control({ handle: "__clone1", op: "click" }).note).toContain("(row 1: 4900000002 | 2026 | Supplier 1)");
  });

  test("a password cell in the row is *** in the answer, never its value", () => {
    const items: FakeControl[] = [];
    const table = new FakeControl({ type: "sap.m.Table", id: "app::Users--table", isA: ["sap.m.Table", "sap.m.ListBase"], methods: { getItems: () => items } });
    const pw = new FakeControl({ type: "sap.m.Input", id: "app::Users--pw-__clone0", isA: ["sap.m.Input", "sap.m.InputBase"], props: { type: "Password", value: "s3cret" }, methods: { getValue: () => "s3cret" } });
    const cells = [textCell("__user0", "alice"), pw];
    const item = new FakeControl({ type: "sap.m.ColumnListItem", id: "app::Users--table-__clone0", isA: ["sap.m.ListItemBase", "sap.m.ColumnListItem"], parent: table, methods: { getCells: () => cells, getType: () => "Navigation" } });
    pw.spec.parent = item;
    items.push(item);
    installPage([table, item, pw]);
    const note = String(ui5Control({ handle: "Users--table-__clone0", op: "click" }).note);
    expect(note).toContain("(row 0: alice | ***)");
    expect(note).not.toContain("s3cret");
  });

  test("a click on a table as a whole is refused with the row to name: it would open whatever row is in its middle", () => {
    const { controls } = materialDocuments();
    installPage(controls);
    const r = ui5Control({ handle: "responsiveTable", op: "click" });
    expect(r.status).toBe("NOTFIT");
    expect(r.note).toContain('is a table: a click on it lands on whichever row is in its middle, and nothing was done. Name the row: {"do":"press","id":"responsiveTable","row":0}');
  });

  test("through the driver: click with row and col acts on that row, not on the table", async () => {
    const w = world(materialDocuments().controls);
    const said = await w.driver.act(normalizeAction({ do: "click", id: "responsiveTable", row: 0, col: "Material Document" }));
    expect(w.clicked).toEqual(["app::List--responsiveTable-__clone0"]);
    expect(said).toContain("(row 0: 4900000001 | 2026 | Supplier 0)");
    // Judged as the same row: the action the guard sees is the row's press.
    const judged = await w.driver.assess(normalizeAction({ do: "click", id: "responsiveTable", row: 0, col: "Supplier" }));
    expect(judged.resolved).toBe("app::List--responsiveTable");
    expect(w.ran).toContainEqual({ fn: "ui5Control", arg: expect.objectContaining({ handle: "app::List--supplierLink-__clone10", op: "facts" }) });
  });
});

/** A value help dialog with a grid table whose rows select by a click on the row: no row selector is drawn. */
function valueHelp(selector: "none" | "hidden") {
  const dialog = new FakeControl({ type: "sap.m.Dialog", id: "valueHelpDialog", isA: ["sap.m.Dialog"] });
  const dlgEl = new Box("valueHelpDialog");
  dialog.dom = dlgEl;
  const rows: FakeControl[] = [];
  const cols = ["Plant", "Name"].map((t) => ({ getVisible: () => true, getLabel: () => ({ getText: () => t }) }));
  const table = new FakeControl({
    type: "sap.ui.table.Table",
    id: "valueHelpDialog-table-ui5table",
    isA: ["sap.ui.table.Table"],
    parent: dialog,
    methods: { getRows: () => rows, getColumns: () => cols, getSelectionMode: () => "Single", getSelectionBehavior: () => "RowOnly", isIndexSelected: () => false },
  });
  const extra: FakeEl[] = [];
  for (const [i, plant] of ["1010", "1710"].entries()) {
    const cells = [plant, `Plant ${i}`].map((t, k) => {
      const el = new Box(`ui5table-rows-row${i}-col${k}`, "td");
      el.innerText = t;
      return { el, c: { getDomRef: () => el, getText: () => t } };
    });
    // The row's own element spans all columns, most of them scrolled out of the table: its middle is outside it.
    const rowEl = new Box(`valueHelpDialog-table-ui5table-rows-row${i}`, "tr", cells.map((x) => x.el));
    rowEl.rect = { width: 3000, height: 20, top: 100, left: -200, bottom: 120, right: 2800 };
    dlgEl.add(rowEl);
    const row = new FakeControl({ type: "sap.ui.table.Row", id: `valueHelpDialog-table-ui5table-rows-row${i}`, isA: ["sap.ui.table.Row"], parent: table, methods: { getIndex: () => i, getBindingContext: () => ({}), getCells: () => cells.map((x) => x.c) } });
    row.dom = rowEl;
    rowEl.setAttribute("data-sap-ui", row.getId());
    rows.push(row);
    if (selector === "hidden") {
      const sel = new Box(`valueHelpDialog-table-ui5table-rowsel${i}`);
      sel.rect = { width: 0, height: 0, top: 0, left: 0, bottom: 0, right: 0 };
      extra.push(sel);
    }
  }
  return { controls: [dialog, table, ...rows], dialog, extra };
}

describe("F7: select and dblclick on a row of a value help's grid table", () => {
  for (const selector of ["none", "hidden"] as const)
    test(`act on a cell of the row, not on the row's whole element (row selector ${selector})`, () => {
      const { controls, extra } = valueHelp(selector);
      installPage(controls);
      const doc = (globalThis as unknown as { document: { getElementById: (id: string) => unknown } }).document;
      const base = doc.getElementById;
      doc.getElementById = (id: string) => extra.find((e) => e.id === id) ?? base(id);
      for (const op of ["select", "dblclick"] as const) {
        const r = ui5Control({ handle: "ui5table-rows-row1", op });
        expect([op, r.status]).toEqual([op, "TARGET"]);
        const row = controls.find((c) => c.getId().endsWith("rows-row1")) as FakeControl;
        const cell = (row.dom as Box).kids[0] as FakeEl;
        expect([op, cell.hasAttribute("data-sap-mcp-target"), row.dom?.hasAttribute("data-sap-mcp-target")]).toEqual([op, true, false]);
        cell.removeAttribute("data-sap-mcp-target");
      }
    });

  test("ui5InTopPopup: inside the popup on top, not inside a popup below it, nothing when none is open", () => {
    const below = new Box("dlg1");
    const top = new Box("dlg2");
    const inBelow = new Box("x1");
    const inTop = new Box("x2");
    below.add(inBelow);
    top.add(inTop);
    const open: { getDomRef: () => FakeEl }[] = [];
    const g = globalThis as Record<string, unknown>;
    installPage([]);
    (g.sap as { ui: { require: unknown } }).ui.require = (n: string) => (n === "sap/m/InstanceManager" ? { getOpenDialogs: () => open, getOpenPopovers: () => [] } : undefined);
    g.getComputedStyle = (e: FakeEl) => ({ zIndex: e === top ? "70" : "60" });
    expect(ui5InTopPopup(inTop as unknown as Element)).toBe(false);
    open.push({ getDomRef: () => top }, { getDomRef: () => below });
    expect(ui5InTopPopup(inTop as unknown as Element)).toBe(true);
    expect(ui5InTopPopup(inBelow as unknown as Element)).toBe(false);
  });

  test('through the driver: a click inside the value help that does not land is not said to be covered by "a popup"', async () => {
    const { controls, dialog } = valueHelp("none");
    const w = world(controls, { timeout: true, popups: [dialog] });
    const err = await w.driver.act(normalizeAction({ do: "dblclick", id: "ui5table-rows-row1" })).catch((e: Error) => e.message);
    expect(err).toContain("it is in the popup on top, but hidden or not ready");
    expect(err).not.toContain("a popup covers it");
    // A control outside the popup on top is covered by it.
    const page = new FakeControl({ type: "sap.m.Button", id: "app--btnGo", isA: ["sap.m.Button"], props: { text: "Go", enabled: true }, handlers: { press: ["onGo"] } });
    const w2 = world([...controls, page], { timeout: true, popups: [dialog] });
    expect(await w2.driver.act(normalizeAction({ do: "press", id: "btnGo" })).catch((e: Error) => e.message)).toContain("a popup covers it: Dialog is open; answer or close it first");
  });
});

/**
 * One launchpad tab on a fake page: the driver's in-page functions run on `controls` (fiori-fixtures), the launchpad's
 * own reads are answered. `timeout`: Playwright's click never lands. `popups`: the dialogs open (sap.m.InstanceManager).
 */
function world(controls: FakeControl[], o: { timeout?: boolean; popups?: FakeControl[]; url?: string; client?: string; apps?: unknown } = {}) {
  const ran: { fn: string; arg?: unknown }[] = [];
  const clicked: string[] = [];
  const opened: string[] = [];
  const url = o.url ?? "https://flp.test/sap/bc/ui2/flp?sap-client=100#Shell-home";
  const install = () => {
    installPage(controls);
    const g = globalThis as Record<string, unknown>;
    const ui = (g.sap as { ui: { require: (n: string) => unknown } }).ui;
    const base = ui.require;
    ui.require = (n: string) => (n === "sap/m/InstanceManager" ? { getOpenDialogs: () => o.popups ?? [], getOpenPopovers: () => [] } : base(n));
    g.getComputedStyle = () => ({ overflowY: "visible", visibility: "visible", zIndex: "60" });
  };
  const markedEl = (): FakeEl | undefined => {
    for (const c of controls) {
      const els = [c.dom, ...Object.values(c.part), ...(c.dom instanceof Box ? c.dom.all() : [])].filter((e): e is FakeEl => !!e);
      const hit = els.find((e) => e.hasAttribute("data-sap-mcp-target"));
      if (hit) return hit;
    }
    return undefined;
  };
  const run = (fn: (...a: unknown[]) => unknown, arg?: unknown) => {
    ran.push({ fn: fn.name || "inline", arg });
    if (fn.name === "ui5Idle") return "idle (busy state, 1 ms)";
    if (fn.name === "ui5Logon") return false;
    if (fn.name === "ui5Info") return { ui5: true, launchpad: true, title: "Fixture", intent: "Shell-home", system: "S4D", client: o.client ?? "100", user: "TESTER", sources: {} };
    if (fn.name === "ui5Apps") return o.apps ?? { apps: [] };
    if (fn.name === "ui5Open") {
      opened.push(String(arg));
      return "OK";
    }
    if (!fn.name && typeof arg === "string" && arg.startsWith("data-sap-mcp")) {
      // The driver takes its mark off again.
      for (const c of controls) for (const e of [c.dom, ...Object.values(c.part), ...(c.dom instanceof Box ? c.dom.all() : [])]) e?.removeAttribute(arg);
      return undefined;
    }
    if (!fn.name) return "ui5";
    install();
    return fn(arg);
  };
  const act = async (what: string) => {
    const el = markedEl();
    if (o.timeout) throw new Error(`locator.${what}: Timeout 8000ms exceeded.`);
    // The control that drew the element: the row a cell of it belongs to, or the control itself.
    let id = el?.getAttribute("data-sap-ui") ?? undefined;
    for (let e = el?.parentElement; !id && e; e = e.parentElement) id = e.getAttribute("data-sap-ui") ?? undefined;
    clicked.push(id ?? el?.id ?? "?");
  };
  const locator = {
    first: () => locator,
    click: () => act("click"),
    dblclick: () => act("dblclick"),
    focus: async () => {},
    count: async () => (markedEl() ? 1 : 0),
    evaluate: async (fn: (e: unknown, a?: unknown) => unknown, arg?: unknown) => {
      const el = markedEl();
      install();
      return fn(el, arg);
    },
  };
  const frame = { isDetached: () => false, url: () => url, evaluate: async (fn: (...a: unknown[]) => unknown, arg?: unknown) => run(fn, arg), waitForLoadState: async () => {}, locator: () => locator };
  const page = {
    frames: () => [frame],
    mainFrame: () => frame,
    url: () => url,
    title: async () => "Fixture",
    keyboard: { press: async () => {} },
    waitForTimeout: async () => {},
    waitForLoadState: async () => {},
    isClosed: () => false,
    bringToFront: async () => {},
    evaluate: async () => ({ hidden: false, focus: true }),
  };
  const tab = { id: "T1", title: "Home", url, page } as unknown as ChromeTab;
  const info: SessionInfo = { id: "chrome:T1", surface: "fiori", where: "browser tab 1", system: "S4D", client: o.client ?? "100" };
  const driver = new FioriDriver(tab, info, 1, { recordReplay: false, idleTimeoutMs: 1000 });
  return { driver, ran, clicked, opened };
}

describe("F15: a Web Dynpro app's address", () => {
  test("wdaOfAddress: the application it names, its configuration and client; parameters it would pass are refused", () => {
    expect(wdaOfAddress("https://flp.test/sap/bc/webdynpro/zns/ztest_order?sap-client=100")).toEqual({ app: "/ZNS/ZTEST_ORDER", client: "100", origin: "https://flp.test" });
    expect(wdaOfAddress("/sap/bc/webdynpro/sap/ztest_list")).toEqual({ app: "ZTEST_LIST" });
    expect(wdaOfAddress("/sap/bc/webdynpro/sap/ztest_list/?sap-wd-configid=ztest_cfg&sap-language=EN")).toEqual({ app: "ZTEST_LIST", config: "ZTEST_CFG" });
    expect(wdaOfAddress("/sap/bc/webdynpro/sap/ztest_list?ORDER=4711")).toEqual({ why: 'open passes no parameters of an address (ORDER); the app opens at its first screen: open it with {"do":"open","app":"/sap/bc/webdynpro/sap/ztest_list"}' });
    // Keys in any case are read, not dropped; one key with two values is refused.
    expect(wdaOfAddress("/sap/bc/webdynpro/sap/ztest_list?SAP-WD-CONFIGID=ztest_cfg&SAP-CLIENT=200")).toEqual({ app: "ZTEST_LIST", config: "ZTEST_CFG", client: "200" });
    expect(wdaOfAddress("/sap/bc/webdynpro/sap/ztest_list?sap-client=100&SAP-Client=200")).toEqual({ why: 'sap-client is given twice, as 100 and 200: open it with {"do":"open","app":"/sap/bc/webdynpro/sap/ztest_list"}' });
    expect(wdaOfAddress("/sap/bc/webdynpro/sap/ztest_list?sap-client=100&sap-client=100")).toEqual({ app: "ZTEST_LIST", client: "100" });
    expect(wdaOfAddress("/sap/bc/webdynpro/sap/a%2Fb")).toHaveProperty("why");
    expect(wdaOfAddress("/sap/bc/webdynpro/../../ui2/flp")).toHaveProperty("why");
    for (const not of ["#SalesOrder-manage", "ZTEST_LIST", "/ZNS/ZTEST_ORDER", "https://flp.test/sap/bc/ui2/flp#Shell-home"]) expect(wdaOfAddress(not)).toBeUndefined();
  });

  test("the transaction lists judge the application an address opens, both ways", () => {
    const open = (app: string): Action => ({ do: "open", app });
    expect(tcodeOf(open("/sap/bc/webdynpro/zns/ztest_order"))).toBe("/ZNS/ZTEST_ORDER");
    const blocked = policyFromEnv({ SAP_BLOCK_TCODES: "/ZNS/ZTEST_ORDER" });
    expect(listRefusal(blocked, open("https://flp.test/sap/bc/webdynpro/zns/ztest_order?sap-client=100"))).toContain("/ZNS/ZTEST_ORDER is blocked");
    expect(listRefusal(blocked, open("/sap/bc/webdynpro/sap/ztest_list"))).toBeUndefined();
    const allowed = policyFromEnv({ SAP_ALLOW_TCODES: "ZTEST_LIST" });
    expect(listRefusal(allowed, open("/sap/bc/webdynpro/sap/ztest_list"))).toBeUndefined();
    expect(listRefusal(allowed, open("/sap/bc/webdynpro/zns/ztest_order"))).toContain("not in SAP_ALLOW_TCODES");
  });

  test("in a launchpad tab: judged and opened as the launchpad's Shell-startWDA, with its configuration", async () => {
    const w = world([]);
    const a = await w.driver.assess(normalizeAction({ do: "open", app: "https://flp.test/sap/bc/webdynpro/zns/ztest_order?sap-client=100&sap-wd-configid=ztest_cfg" }));
    expect(a).toMatchObject({ risk: "navigate", app: "#Shell-startWDA?sap-ui2-wd-app-id=/ZNS/ZTEST_ORDER&sap-ui2-wd-conf-id=ZTEST_CFG" });
    // The lists see the application the launchpad starts.
    const v = decide(policyFromEnv({ SAP_WRITE: "off", SAP_BLOCK_TCODES: "/ZNS/ZTEST_ORDER" }), normalizeAction({ do: "open", app: "/sap/bc/webdynpro/zns/ztest_order" }), a);
    expect(v).toEqual({ run: false, refused: expect.stringContaining("/ZNS/ZTEST_ORDER is blocked") });
    expect(await w.driver.act(normalizeAction({ do: "open", app: "/sap/bc/webdynpro/sap/ztest_list" }))).toStartWith("open #Shell-startWDA?sap-ui2-wd-app-id=ZTEST_LIST; idle");
    expect(w.opened).toEqual(["#Shell-startWDA?sap-ui2-wd-app-id=ZTEST_LIST"]);
  });

  test('in a launchpad tab: "config" opens that configuration, as in a Web Dynpro tab; named twice or without an address, refused', async () => {
    const w = world([]);
    const action = normalizeAction({ do: "open", app: "/sap/bc/webdynpro/sap/s_epm_fpm_po", config: "my_cfg" });
    const a = await w.driver.assess(action);
    expect(a).toMatchObject({ risk: "navigate", app: "#Shell-startWDA?sap-ui2-wd-app-id=S_EPM_FPM_PO&sap-ui2-wd-conf-id=MY_CFG" });
    // Acted as judged (the server acts with asJudged's action), and acted on directly: that configuration opens.
    expect(await w.driver.act(asJudged(action, a))).toStartWith("open #Shell-startWDA?sap-ui2-wd-app-id=S_EPM_FPM_PO&sap-ui2-wd-conf-id=MY_CFG");
    expect(await w.driver.act(action)).toStartWith("open #Shell-startWDA?sap-ui2-wd-app-id=S_EPM_FPM_PO&sap-ui2-wd-conf-id=MY_CFG");
    expect(w.opened).toEqual(["#Shell-startWDA?sap-ui2-wd-app-id=S_EPM_FPM_PO&sap-ui2-wd-conf-id=MY_CFG", "#Shell-startWDA?sap-ui2-wd-app-id=S_EPM_FPM_PO&sap-ui2-wd-conf-id=MY_CFG"]);
    const refused: [Record<string, unknown>, string][] = [
      [{ app: "/sap/bc/webdynpro/sap/s_epm_fpm_po?sap-wd-configid=other_cfg", config: "my_cfg" }, 'the address names configuration OTHER_CFG, and "config" MY_CFG'],
      [{ app: "#PurchaseOrder-manage", config: "my_cfg" }, 'open\'s "config" is a Web Dynpro app\'s configuration'],
      [{ app: "#Shell-startWDA?sap-ui2-wd-app-id=S_EPM_FPM_PO", config: "my_cfg" }, 'open\'s "config" is a Web Dynpro app\'s configuration'],
    ];
    for (const [x, why] of refused) {
      const v = world([]);
      expect(await v.driver.assess(normalizeAction({ do: "open", ...x })).catch((e: Error) => e.message)).toContain(why);
      expect(await v.driver.act(normalizeAction({ do: "open", ...x })).catch((e: Error) => e.message)).toContain(why);
      expect(v.opened).toEqual([]);
    }
  });

  test("in a launchpad tab: another host, another client, parameters, a key or a launchpad that cannot start it are refused, and nothing opens", async () => {
    const cases: [string, Record<string, unknown>, string, Parameters<typeof world>[1]?][] = [
      ["other host", { app: "https://other.test/sap/bc/webdynpro/sap/ztest_list" }, "that address is on https://other.test, and this tab on https://flp.test"],
      ["other client", { app: "/sap/bc/webdynpro/sap/ztest_list?sap-client=200" }, "that address is for client 200, and this tab is logged on to client 100"],
      ["other client, key in capitals", { app: "/sap/bc/webdynpro/sap/ztest_list?SAP-CLIENT=200" }, "that address is for client 200, and this tab is logged on to client 100"],
      ["parameters", { app: "/sap/bc/webdynpro/sap/ztest_list?ORDER=4711" }, "open passes no parameters of an address (ORDER)"],
      ["key", { app: "/sap/bc/webdynpro/sap/ztest_list", key: "4711" }, "a Web Dynpro app opens at its first screen"],
      ["no Shell-startWDA", { app: "/sap/bc/webdynpro/sap/ztest_list" }, "this launchpad cannot start Web Dynpro apps (#Shell-startWDA)", { apps: { ok: false, apps: [] } }],
    ];
    for (const [name, a, why, o] of cases) {
      const w = world([], o);
      const err = await w.driver.assess(normalizeAction({ do: "open", ...a })).catch((e: Error) => e.message);
      expect([name, err]).toEqual([name, expect.stringContaining(why)]);
      const err2 = await w.driver.act(normalizeAction({ do: "open", ...a })).catch((e: Error) => e.message);
      expect([name, err2]).toEqual([name, expect.stringContaining(why)]);
      expect(w.opened).toEqual([]);
    }
  });

  test("in a Web Dynpro tab: the address is opened as the application's name; parameters are refused", () => {
    const a = assessWda(normalizeAction({ do: "open", app: "/sap/bc/webdynpro/zns/ztest_order?sap-wd-configid=ztest_cfg" }), undefined);
    expect(a).toMatchObject({ risk: "navigate", reason: "open /ZNS/ZTEST_ORDER at its first screen" });
    expect(() => assessWda(normalizeAction({ do: "open", app: "/sap/bc/webdynpro/zns/ztest_order?ORDER=1" }), undefined)).toThrow("open passes no parameters of an address (ORDER)");
  });
});

describe('F15: sap_act with "app"', () => {
  const assess = (a: Action): Assessment => ({ risk: "navigate", reason: a.do });
  async function setup(surface: "fiori" | "webdynpro" | "webgui" | "sapgui", transaction: string, more: Partial<SessionInfo> = {}) {
    const s = new FakeSurface(surface);
    s.add({ id: "chrome:1", system: "S4D", transaction, ...more }, { assess });
    const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off" }), surfaces: [s], pollMs: 5 });
    const client = new Client({ name: "test", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const call = async (args: Record<string, unknown>) => {
      const r = (await client.callTool({ name: "sap_act", arguments: args })) as { isError?: boolean; content: { text?: string }[] };
      return { error: r.isError === true, text: r.content.map((c) => c.text ?? "").join("\n") };
    };
    return { s, call };
  }
  test("a Web Dynpro address with a look, in a launchpad tab: opened, then the screen", async () => {
    const app = "https://flp.test/sap/bc/webdynpro/zns/ztest_order?sap-client=100";
    const { s, call } = await setup("fiori", "Shell-home");
    const r = await call({ app, do: "look" });
    expect(r.error).toBe(false);
    expect(s.acts()).toEqual([{ do: "open", app }]);
    expect(r.text).not.toContain("was not opened");
  });
  test("an app nothing opens beside a look or actions is said, not dropped in silence", async () => {
    const { s, call } = await setup("fiori", "Shell-home");
    const r = await call({ app: "Test Orders", do: "look" });
    expect(r.text).toStartWith('NOTE "app" "Test Orders" was not opened here: to open it, send {"do":"open","app":"Test Orders"} alone.');
    expect(s.acts()).toEqual([]);
    // The app on screen is no news.
    const same = await setup("webgui", "VA02");
    expect((await same.call({ app: "VA02", actions: [{ do: "key", key: "Enter" }] })).text).not.toContain("was not opened");
  });
  test("on an SAP GUI screen an app beside other fields stays a silent echo: open there would leave the transaction, or is refused", async () => {
    for (const surface of ["sapgui", "webgui"] as const) {
      // A transaction beside actions while in MIGO (the parallel {"app":"SMEN","actions":[]}): MIGO is not left, and not advised.
      const migo = await setup(surface, "MIGO");
      const r = await migo.call({ app: "SMEN", actions: [{ do: "key", key: "Enter" }] });
      expect([surface, r.text]).toEqual([surface, expect.not.stringContaining("was not opened")]);
      expect(migo.s.acts()).toEqual([{ do: "key", key: "Enter" }]);
      // A name that is no transaction, with a look: no advice to open what open would refuse.
      const named = await setup(surface, "MIGO");
      const r2 = await named.call({ app: "Goods Movement", do: "look" });
      expect([surface, r2.error, r2.text]).toEqual([surface, false, expect.not.stringContaining("was not opened")]);
      expect(named.s.acts()).toEqual([]);
    }
  });
  test("a Web Dynpro address of the app on screen, beside a look or actions, is not opened again, and is no news", async () => {
    const address = "/sap/bc/webdynpro/zns/ztest_order";
    const cases = [await setup("fiori", "Shell-startWDA", { wda: "/ZNS/ZTEST_ORDER" }), await setup("webdynpro", "/ZNS/ZTEST_ORDER")];
    for (const { s, call } of cases) {
      const r = await call({ app: address, actions: [{ do: "key", key: "Enter" }] });
      expect(r.text).not.toContain("was not opened");
      const r2 = await call({ app: address, do: "look" });
      expect(r2.text).not.toContain("was not opened");
      expect(s.acts()).toEqual([{ do: "key", key: "Enter" }]);
    }
  });
});

describe("F15: in a Web Dynpro tab, open refuses an address of another host or client before the tab moves", () => {
  /** A Web Dynpro tab on https://flp.test, client 100: goto is recorded, then stops the open (its first screen is another test's). */
  function wdaTab(url = "https://flp.test/sap/bc/webdynpro/sap/ztest_list?sap-client=100") {
    const gone: string[] = [];
    const frame: Record<string, unknown> = {
      evaluate: async (fn: { name?: string }) => (fn.name === "extractWdaFacts" ? { wda: true, app: "ZTEST_LIST", config: "", title: "Test List", language: "EN", client: "100" } : undefined),
      parentFrame: () => null,
    };
    const page = {
      url: () => url,
      mainFrame: () => frame,
      isClosed: () => false,
      on: () => page,
      goto: async (to: string) => {
        gone.push(to);
        throw new Error("stop after goto");
      },
    };
    frame.page = () => page;
    const info: SessionInfo = { id: "chrome:wda", surface: "webdynpro", where: "Test List", client: "100", transaction: "ZTEST_LIST" };
    return { driver: new WebDynproDriver(info, page as unknown as Page, {} as never), gone };
  }

  test("another host and another client are refused, and the tab is not moved; the same host and client open", async () => {
    const refused: [string, string][] = [
      ["https://other.test/sap/bc/webdynpro/sap/ztest_order", "that address is on https://other.test, and this tab on https://flp.test; nothing was opened."],
      ["/sap/bc/webdynpro/sap/ztest_order?sap-client=200", "that address is for client 200, and this tab is logged on to client 100; nothing was opened."],
      ["https://flp.test/sap/bc/webdynpro/sap/ztest_order?SAP-CLIENT=200", "that address is for client 200, and this tab is logged on to client 100; nothing was opened."],
    ];
    for (const [app, why] of refused) {
      const t = wdaTab();
      expect([app, await t.driver.act(normalizeAction({ do: "open", app })).catch((e: Error) => e.message)]).toEqual([app, expect.stringContaining(why)]);
      expect(t.gone).toEqual([]);
    }
    const t = wdaTab();
    expect(await t.driver.act(normalizeAction({ do: "open", app: "https://flp.test/sap/bc/webdynpro/sap/ztest_order?sap-client=100" })).catch((e: Error) => e.message)).toBe("stop after goto");
    expect(t.gone).toEqual(["https://flp.test/sap/bc/webdynpro/sap/ztest_order?sap-client=100&sap-language=EN"]);
  });
});
