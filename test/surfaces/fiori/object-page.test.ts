/**
 * A Fiori object page: its sections, its edit mode, and the steps on it in one call.
 * - Sections (the live test of 2026-11-23 on S/4 2025, F8): every section's title on one line, also those behind the
 *   overflow; a section is selected, and read, by its title.
 * - Object-page steps in one call (bench 2026-12-07: every Fiori edit spent a turn after Edit only to read the ids of
 *   the fields it opened, and a turn after each section select to find the section in the view):
 *   - a field's wrapper id (as the display view shows it) takes set, combo and check once Edit ran, and says what to
 *     do while the page is in display mode;
 *   - a row id the view showed stays good after the table draws its rows anew (Edit binds it to the draft);
 *   - Edit is waited for until the page is in edit mode; a section select until the section stays where it was put;
 *   - the view leaves out what an object page's sticky title covers;
 *   - the guard still judges Edit and Save as writes: refused with writes off, in a batch as alone.
 * Synthetic UI5 (fiori-fixtures) and a fake launchpad tab; no SAP.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { ChromeTab } from "../../../src/surfaces/browser/chrome.js";
import { policyFromEnv } from "../../../src/guard/guard.js";
import type { SessionInfo } from "../../../src/core/types.js";
import { FioriDriver } from "../../../src/surfaces/fiori/driver.js";
import { assessAction } from "../../../src/surfaces/fiori/risk.js";
import { createServer } from "../../../src/mcp/server.js";
import { FakeSurface } from "../../helpers/fakes.js";
import { FakeControl, FakeEl, installPage, item, marked, removePage } from "../../helpers/fiori-fixtures.js";
import type { ControlFacts } from "../../../src/surfaces/fiori/page/types.js";
import { ui5Control } from "../../../src/surfaces/fiori/page/control.js";
import { ui5EditState } from "../../../src/surfaces/fiori/page/draft.js";
import { ui5Idle } from "../../../src/surfaces/fiori/page/idle.js";
import { ui5Look } from "../../../src/surfaces/fiori/page/look.js";

afterEach(() => {
  removePage();
  delete (globalThis as Record<string, unknown>).__sapMcpRows;
});

const button = (id: string, text: string) => new FakeControl({ type: "sap.m.Button", id, props: { text, enabled: true }, handlers: { press: ["onPress"] } });

/** A smart field: in edit mode it draws `inner`, in display mode a text and is not editable. */
function smartField(id: string, inner: FakeControl | null) {
  const display = new FakeControl({ type: "sap.m.Text", id: `${id}-text`, props: { text: "–" } });
  return new FakeControl({
    type: "sap.ui.comp.smartfield.SmartField",
    id,
    isA: ["sap.ui.core.Control"],
    props: { editable: !!inner, contextEditable: !!inner },
    methods: { getInnerControls: () => [inner ?? display] },
  });
}

describe("a field's wrapper id takes the value once the page is in edit mode", () => {
  test("set on the smart field: typed into the input it draws, judged on that input", () => {
    const input = new FakeControl({ type: "sap.m.Input", id: "app--PurchasingGroup::Field-input", isA: ["sap.m.InputBase"], props: { editable: true, enabled: true, value: "" } });
    const wrapper = smartField("app--PurchasingGroup::Field", input);
    installPage([wrapper, input]);
    const r = ui5Control({ handle: "PurchasingGroup::Field", op: "fill", value: "001" });
    expect(r.status).toBe("TARGET");
    expect(marked([wrapper, input])).toBe("app--PurchasingGroup::Field-input");
    // The guard judges the control acted on: the input, a field.
    const f = ui5Control({ handle: "PurchasingGroup::Field", op: "facts" });
    expect(f.facts?.id).toBe("app--PurchasingGroup::Field-input");
    expect(assessAction({ do: "set", id: "PurchasingGroup::Field", value: "001" }, f.facts).risk).not.toBe("commit");
  });

  test("combo on the smart field: the entry of the combo box it draws, by key", () => {
    const combo = new FakeControl({
      type: "sap.m.ComboBox",
      id: "app--ShippingCondition::Field-comboBoxEdit",
      isA: ["sap.m.ComboBoxBase"],
      props: { editable: true, enabled: true },
      methods: { getItems: () => [item("01", "Standard"), item("05", "Ext. Planning")], setSelectedItem: () => {} },
    });
    const wrapper = smartField("app--ShippingCondition::Field", combo);
    installPage([wrapper, combo]);
    const r = ui5Control({ handle: "ShippingCondition::Field", op: "combo", value: "05" });
    expect(r.status).toBe("DONE");
    expect(r.note).toContain('chose "Ext. Planning"');
    expect(r.note).toContain("#comboBoxEdit");
  });

  test("check on the smart field: its check box", () => {
    const box = new FakeControl({ type: "sap.m.CheckBox", id: "app--IsLocked::Field-cBoxBool", props: { editable: true, enabled: true, selected: false } });
    const wrapper = smartField("app--IsLocked::Field", box);
    installPage([wrapper, box]);
    const r = ui5Control({ handle: "IsLocked::Field", op: "check", value: true });
    expect(r.status).toBe("TARGET");
    expect(r.note).toContain("-> checked");
    expect(marked([wrapper, box])).toBe("app--IsLocked::Field-cBoxBool");
  });

  test("display mode: refused as read-only, with what to do (Edit first, the same id after it)", () => {
    const wrapper = smartField("app--PurchasingGroup::Field", null);
    const edit = button("app--edit", "Edit");
    installPage([edit, wrapper]);
    for (const op of ["fill", "combo", "check"] as const) {
      const r = ui5Control({ handle: "PurchasingGroup::Field", op, value: "001" });
      expect(r.status).toBe("DISABLED");
      expect(r.note).toContain("is read-only: the page is in display mode. Press Edit first");
      expect(r.note).toContain('{"do":"press","id":"edit"}');
    }
    expect(marked([edit, wrapper])).toBeUndefined();
  });

  test("a press on a wrapper of a link (display) stays on the wrapper: nothing is unwrapped but fields", () => {
    const link = new FakeControl({ type: "sap.m.Link", id: "app--Supplier::Field-link", props: { text: "4711", enabled: true }, handlers: { press: ["onNav"] } });
    const wrapper = new FakeControl({ type: "sap.ui.comp.smartfield.SmartField", id: "app--Supplier::Field", props: { editable: false }, methods: { getInnerControls: () => [link] } });
    installPage([wrapper, link]);
    expect(ui5Control({ handle: "Supplier::Field", op: "facts" }).facts?.id).toBe("app--Supplier::Field");
  });
});

describe("a row id from the view stays good after the table draws its rows again", () => {
  const table = (rows: FakeControl[]) => new FakeControl({ type: "sap.m.Table", id: "app--to_Plant::LineItem::responsiveTable", methods: { getItems: () => rows } });
  const row = (id: string, path: string, parent?: FakeControl) =>
    new FakeControl({
      type: "sap.m.ColumnListItem",
      id,
      isA: ["sap.m.ListItemBase"],
      props: { type: "Navigation" },
      ...(parent ? { parent } : {}),
      methods: { getBindingContext: () => ({ getPath: () => path }) },
    });

  /** The display page as the agent read it, then the same rows drawn anew for the draft. */
  function redraw(newRows: [string, string][]) {
    const rows1: FakeControl[] = [];
    const t1 = table(rows1);
    rows1.push(row("app--LineItem-__clone904", "/C_Plant(Product='RM15',Plant='1710',DraftUUID=guid'00000000-0000-0000-0000-000000000000',IsActiveEntity=true)", t1));
    rows1.push(row("app--LineItem-__clone905", "/C_Plant(Product='RM15',Plant='1010',DraftUUID=guid'00000000-0000-0000-0000-000000000000',IsActiveEntity=true)", t1));
    installPage([t1, ...rows1]);
    ui5Look({ compact: true });
    const rows2: FakeControl[] = [];
    const t2 = table(rows2);
    for (const [id, path] of newRows) rows2.push(row(id, path, t2));
    installPage([t2, ...rows2]);
    return rows2;
  }

  test("the same object's row: acted on and judged as that row", () => {
    const rows = redraw([
      ["app--LineItem-__clone1375", "/C_Plant(Product='RM15',Plant='1010',DraftUUID=guid'42010aa4-0003-1fd1-bccc-9ab16f458000',IsActiveEntity=false)"],
      ["app--LineItem-__clone1376", "/C_Plant(Product='RM15',Plant='1710',DraftUUID=guid'42010aa4-0003-1fd1-bccc-9ab16f458000',IsActiveEntity=false)"],
    ]);
    expect(ui5Control({ handle: "LineItem-__clone904", op: "facts" }).facts?.id).toBe("app--LineItem-__clone1376");
    const r = ui5Control({ handle: "LineItem-__clone904", op: "click" });
    expect(r.status).not.toBe("NOTFOUND");
    expect(marked(rows)).toBe("app--LineItem-__clone1376");
  });

  test("the object is not in the table any more, or twice: no row (the id names nothing)", () => {
    redraw([["app--LineItem-__clone1375", "/C_Plant(Product='RM15',Plant='1010',IsActiveEntity=false)"]]);
    expect(ui5Control({ handle: "LineItem-__clone904", op: "click" }).status).toBe("NOTFOUND");
    removePage();
    delete (globalThis as Record<string, unknown>).__sapMcpRows;
    redraw([
      ["app--LineItem-__clone1375", "/C_Plant(Product='RM15',Plant='1710',IsActiveEntity=false)"],
      ["app--LineItem-__clone1376", "/C_Plant(Product='RM15',Plant='1710',IsActiveEntity=false)"],
    ]);
    expect(ui5Control({ handle: "LineItem-__clone904", op: "click" }).status).toBe("NOTFOUND");
  });
});

describe("Edit and the edit mode", () => {
  test("a press on an object page's Edit says so; on Save it does not", () => {
    const edit = button("app--edit", "Edit");
    const save = button("app--save", "Save");
    installPage([edit, save]);
    expect(ui5Control({ handle: "edit", op: "click" }).edit).toBe(true);
    expect(ui5Control({ handle: "save", op: "click" }).edit).toBeUndefined();
  });

  test("the page's edit state is read from its ui model", () => {
    const ui = { v: false };
    const opl = new FakeControl({ type: "sap.uxap.ObjectPageLayout", id: "app--objectPage", methods: { getModel: () => ({ getProperty: (p: string) => (p === "/editable" ? ui.v : undefined) }) } });
    installPage([opl]);
    expect(ui5EditState()).toBe("display");
    ui.v = true;
    expect(ui5EditState()).toBe("edit");
  });

  test("the view's Edit says what may follow it in the same call, once", () => {
    installPage([button("app--edit", "Edit")]);
    expect(ui5Look({ compact: true })).toContain('#edit "Edit" (after it, set/combo/check take the field ids shown here, in the same call too)');
  });
});

describe("the view leaves out what an object page's sticky title covers", () => {
  test("a section scrolled under the title is not in the view; the one below it is", () => {
    const at = (el: FakeEl, top: number, bottom: number) => {
      el.getBoundingClientRect = () => ({ width: 100, height: bottom - top, top, left: 10, bottom, right: 110 });
      return el;
    };
    const opl = new FakeControl({ type: "sap.uxap.ObjectPageLayout", id: "app--objectPage" });
    const hidden = new FakeControl({ type: "sap.m.Text", id: "app--espp", props: { text: "Under the title" } });
    const shown = new FakeControl({ type: "sap.m.Text", id: "app--plants", props: { text: "Plants table" } });
    const title = at(new FakeEl("app--objectPage-headerTitle"), 52, 183);
    const area = at(new FakeEl("app--objectPage-opwrapper"), 52, 757);
    area.classList = { contains: (c: string) => c === "sapUxAPObjectPageWrapper" };
    (area as unknown as { contains: (e: unknown) => boolean }).contains = (e) => e === hidden.dom || e === shown.dom;
    (opl.dom as unknown as { children: FakeEl[] }).children = [title, area];
    at(hidden.dom as FakeEl, 100, 170);
    at(shown.dom as FakeEl, 190, 260);
    installPage([opl, hidden, shown]);
    const v = ui5Look({ compact: true });
    expect(v).toContain("Plants table");
    expect(v).not.toContain("Under the title");
    // Read alone (an id), the whole control counts, covered or not.
    expect(ui5Look({ compact: true, id: "espp" })).toContain("Under the title");
  });

  // Gate 2026-12-08 P8: a short last section (Items, selected) lay under the title after a scroll; the view printed its
  // heading "(selected)" with its table left out, the full view too.
  function scrolledToEnd() {
    const at = (el: FakeEl, top: number, bottom: number) => {
      el.getBoundingClientRect = () => ({ width: 100, height: bottom - top, top, left: 10, bottom, right: 110 });
      return el;
    };
    const holds = (el: FakeEl, kids: () => unknown[]) => {
      (el as unknown as { contains: (e: unknown) => boolean }).contains = (e) => e === el || kids().includes(e);
    };
    const general = new FakeControl({ type: "sap.uxap.ObjectPageSection", id: "app--general", props: { title: "General" } });
    const items = new FakeControl({ type: "sap.uxap.ObjectPageSection", id: "app--items", props: { title: "Items" } });
    const opl = new FakeControl({ type: "sap.uxap.ObjectPageLayout", id: "app--objectPage", methods: { getSelectedSection: () => "app--items", getSections: () => [general, items] } });
    general.spec.parent = opl;
    items.spec.parent = opl;
    const plant = new FakeControl({ type: "sap.m.Text", id: "app--plant", props: { text: "Plant 1000" } });
    const table = new FakeControl({ type: "sap.m.Text", id: "app--itemsTable", props: { text: "Movement 601, 248 PC" } });
    const spacer = new FakeControl({ type: "sap.m.Text", id: "app--after", props: { text: "Below the title" } });
    const title = at(new FakeEl("app--objectPage-headerTitle"), 52, 183);
    const area = at(new FakeEl("app--objectPage-opwrapper"), 52, 757);
    area.classList = { contains: (c: string) => c === "sapUxAPObjectPageWrapper" };
    holds(area, () => [general.dom, items.dom, plant.dom, table.dom, spacer.dom]);
    holds(general.dom as FakeEl, () => [plant.dom]);
    holds(items.dom as FakeEl, () => [table.dom]);
    (opl.dom as unknown as { children: FakeEl[] }).children = [title, area];
    // General and the Items table wholly under the title (52-183); the Items section ends right at its edge.
    at(general.dom as FakeEl, -400, 90);
    at(plant.dom as FakeEl, 60, 85);
    at(items.dom as FakeEl, 90, 183);
    at(table.dom as FakeEl, 120, 170);
    at(spacer.dom as FakeEl, 300, 320);
    installPage([opl, general, items, plant, table, spacer]);
  }

  test("the selected section's content under the title stays in the view; a section all under it does not", () => {
    scrolledToEnd();
    const v = ui5Look({ compact: true });
    expect(v).toContain("Movement 601, 248 PC");
    expect(v).toContain("Below the title");
    expect(v).not.toContain("Plant 1000");
  });

  test("the full view leaves nothing out under the title", () => {
    scrolledToEnd();
    const v = ui5Look({ compact: false });
    expect(v).toContain("Movement 601, 248 PC");
    expect(v).toContain("Plant 1000");
  });
});

describe("the driver waits after Edit and after a section select", () => {
  const INFO: SessionInfo = { id: "chrome:T1", surface: "fiori", where: "tab", transaction: "Product-manage" };
  function tab(answer: (name: string, arg: unknown) => unknown, ran: string[]): ChromeTab {
    const frame = {
      isDetached: () => false,
      url: () => "https://host/sap/bc/ui2/flp",
      evaluate: async (fn: (...a: unknown[]) => unknown, arg?: unknown) => {
        ran.push(fn.name || "inline");
        const a = answer(fn.name, arg);
        if (a !== undefined) return a;
        if (fn.name === "ui5Idle") return "idle (busy state, 1 ms)";
        if (fn.name === "ui5Logon") return false;
        return fn.name ? undefined : "ui5";
      },
      waitForLoadState: async () => {},
      locator: () => ({ first: () => ({ click: async () => {} }) }),
    };
    const page = { frames: () => [frame], mainFrame: () => frame, url: () => "https://host/sap/bc/ui2/flp", title: async () => "Product", keyboard: { press: async () => {} }, waitForTimeout: async () => {}, waitForLoadState: async () => {} };
    return { id: "T1", title: "Product", url: page.url(), page } as unknown as ChromeTab;
  }

  test("Edit: the act ends once the page is in edit mode", async () => {
    const ran: string[] = [];
    let polls = 0;
    const d = new FioriDriver(
      tab((name) => {
        if (name === "ui5Control") return { status: "TARGET", note: "ObjectPageHeaderActionButton #edit", edit: true };
        if (name === "ui5EditState") return ++polls < 3 ? "display" : "edit";
        return undefined;
      }, ran),
      INFO,
      1,
      { recordReplay: false, idleTimeoutMs: 1000 },
    );
    const note = await d.act({ do: "press", id: "edit" });
    expect(polls).toBe(3);
    expect(note).not.toContain("not in edit mode");
  });

  test("Edit that asks a question (a popup): not waited for", async () => {
    const ran: string[] = [];
    const d = new FioriDriver(
      tab((name) => (name === "ui5Control" ? { status: "TARGET", note: "ObjectPageHeaderActionButton #edit", edit: true } : name === "ui5EditState" ? "popup" : undefined), ran),
      INFO,
      1,
      { recordReplay: false, idleTimeoutMs: 1000 },
    );
    await d.act({ do: "press", id: "edit" });
    expect(ran.filter((x) => x === "ui5EditState")).toHaveLength(1);
  });

  test("another press: no edit wait", async () => {
    const ran: string[] = [];
    const d = new FioriDriver(tab((name) => (name === "ui5Control" ? { status: "TARGET", note: "Button #go" } : undefined), ran), INFO, 1, { recordReplay: false, idleTimeoutMs: 1000 });
    await d.act({ do: "press", id: "go" });
    expect(ran).not.toContain("ui5EditState");
  });

  test("select of a section: scrolled to again while lazy content pushes it away", async () => {
    const ran: string[] = [];
    const places = ["moved", "there"];
    const d = new FioriDriver(
      tab((name) => (name === "ui5Control" ? { status: "DONE", note: 'section "Plants" of the object page', section: "app--Plants::Section" } : name === "ui5SectionPlace" ? places.shift() : undefined), ran),
      INFO,
      1,
      { recordReplay: false, idleTimeoutMs: 1000 },
    );
    const note = await d.act({ do: "select", id: "Plants" });
    expect(note).toStartWith('select section "Plants" of the object page; idle');
    expect(ran.filter((x) => x === "ui5SectionPlace")).toHaveLength(2);
  });
});

describe("a page whose autowaiter never settles reads as idle when nothing shows busy", () => {
  test("waitForUI5 ran out: the busy state still gets its look", async () => {
    installPage([]);
    const g = globalThis as unknown as { sap: { ui: { require: (n: unknown, ok?: (x: unknown) => void) => unknown } } };
    const base = g.sap.ui.require;
    const RR = { waitForUI5: () => new Promise((_r, no) => setTimeout(() => no(new Error("timeout")), 400)) };
    g.sap.ui.require = (n: unknown) => (n === "sap/ui/test/RecordReplay" ? RR : n === "sap/ui/core/Component" ? { registry: { all: () => ({}) } } : base(n));
    (globalThis as unknown as { document: { querySelectorAll: (s: string) => unknown[] } }).document.querySelectorAll = () => [];
    const r = await ui5Idle({ timeoutMs: 300, recordReplay: true });
    expect(r).toStartWith("idle (busy state; UI5 still waits on work, ");
  });
});

describe("the guard: Edit and Save in one call are writes, refused with writes off", () => {
  const facts = (id: string, text: string): ControlFacts => ({ type: "sap.uxap.ObjectPageHeaderActionButton", id: `app--${id}`, text, buttonType: "Default", handlers: ["onPress"] });
  const field: ControlFacts = { type: "sap.m.Input", id: "app--PurchasingGroup::Field-input", text: "", field: true };
  async function server(edit: boolean) {
    const fiori = new FakeSurface("fiori");
    fiori.add(
      { id: "chrome:1", system: "XYZ", transaction: "Product-manage" },
      {
        view: "FIORI  Product-manage  system XYZ\nPAGE Product (#Product-manage&/P('1'))\nObjectPageHeader #objectPageHeader\n  ObjectPageHeaderActionButton #edit \"Edit\"",
        assess: (a) => assessAction(a, a.id === "edit" ? facts("edit", "Edit") : a.id === "save" ? facts("save", "Save") : field),
      },
    );
    const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: edit ? "on" : "off" }), surfaces: [fiori], pollMs: 5 });
    const client = new Client({ name: "test", version: "0" }, { capabilities: {} });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const call = async (args: Record<string, unknown>) => {
      const r = (await client.callTool({ name: "sap_act", arguments: args })) as { isError?: boolean; content: { text?: string }[] };
      return { error: r.isError === true, text: r.content.map((c) => c.text ?? "").join("\n") };
    };
    return { fiori, call };
  }

  test("writes off: Edit, set, Save is refused at Edit; nothing runs", async () => {
    const { fiori, call } = await server(false);
    const r = await call({ actions: [{ do: "press", id: "edit" }, { do: "set", id: "PurchasingGroup::Field", value: "001" }, { do: "press", id: "save" }] });
    expect(r.error).toBe(true);
    expect(r.text).toContain("action 1");
    expect(r.text).toContain("refused");
    expect(fiori.acts()).toHaveLength(0);
  });

  test("writes off, on a draft already open: the set runs, Save is refused", async () => {
    const { fiori, call } = await server(false);
    const r = await call({ actions: [{ do: "set", id: "PurchasingGroup::Field", value: "001" }, { do: "press", id: "save" }] });
    expect(r.error).toBe(true);
    expect(r.text).toContain("Ran 1 of 2 actions");
    expect(r.text).toContain("action 2");
    expect(fiori.acts().map((a) => a.do)).toEqual(["set"]);
  });

  test("Edit and Save are judged as writes", () => {
    expect(assessAction({ do: "press", id: "edit" }, facts("edit", "Edit")).risk).toBe("commit");
    expect(assessAction({ do: "press", id: "save" }, facts("save", "Save")).risk).toBe("commit");
  });
});

// ---- Sections (the live test of 2026-11-23, F8): tabs behind the overflow, and the SECTIONS line's titles.

/** An object page with two sections; the second one's tab is in the overflow. */
function objectPage() {
  const calls: string[] = [];
  let selected = "po::Item--General::Section";
  const opl: FakeControl = new FakeControl({
    type: "sap.uxap.ObjectPageLayout",
    id: "po::Item--objectPage",
    methods: {
      getAggregation: ((n: string) => (n === "_anchorBar" ? bar : null)) as never,
      getSelectedSection: () => selected,
      setSelectedSection: ((s: FakeControl) => {
        selected = s.getId();
        calls.push(`select ${s.getId()}`);
      }) as never,
      scrollToSection: ((id: string) => calls.push(`scroll ${id}`)) as never,
    },
  });
  const barControl = new FakeControl({ type: "sap.m.IconTabHeader", id: "po::Item--objectPage-anchBar", parent: opl });
  const section = (key: string, title: string) => new FakeControl({ type: "sap.uxap.ObjectPageSection", id: `po::Item--${key}::Section`, isA: ["sap.uxap.ObjectPageSectionBase"], props: { title }, parent: opl });
  const general = section("General", "General Information");
  const flow = section("ProcessFlow", "Process Flow");
  const anchor = (s: FakeControl, hidden = false) =>
    new FakeControl({ type: "sap.m.IconTabFilter", id: `po::Item--objectPage-anchBar-${s.getId()}-anchor`, isA: ["sap.m.IconTabFilter"], props: { text: String(s.props.title) }, parent: barControl, hidden, methods: { getKey: () => s.getId() } });
  const anchors = [anchor(general), anchor(flow, true)];
  const bar = { getItems: () => anchors };
  return { controls: [opl, barControl, ...anchors, general, flow], calls };
}

describe("F8: object-page sections", () => {
  test("all section titles on one line, also those behind the overflow; no line per tab", () => {
    const { controls } = objectPage();
    installPage(controls);
    const view = ui5Look({ compact: true });
    expect(view).toContain('SECTIONS General Information (selected) | Process Flow  (select one by its title: {"do":"select","id":"Process Flow"})');
    expect(view).not.toContain("IconTabFilter");
  });
  test("select by title or by the tab's id goes through the layout, not a click", () => {
    const { controls, calls } = objectPage();
    installPage(controls);
    const facts = ui5Control({ handle: "Process Flow", op: "facts" }).facts;
    expect(facts?.type).toBe("sap.uxap.ObjectPageSection");
    expect(assessAction({ do: "select", id: "Process Flow" }, facts).risk).toBe("navigate");
    expect(ui5Control({ handle: "Process Flow", op: "select" })).toMatchObject({ status: "DONE", note: 'section "Process Flow" of the object page' });
    expect(calls).toEqual(["select po::Item--ProcessFlow::Section", "scroll po::Item--ProcessFlow::Section"]);
    // The tab sits in the overflow (not drawn): still selected (live #26: "covered, hidden or not ready").
    expect(ui5Control({ handle: "ProcessFlow::Section-anchor", op: "select" }).status).toBe("DONE");
    expect(marked(controls)).toBeUndefined();
  });
});

test("an object-page section is read by the title the SECTIONS line names", () => {
  const sec = new FakeControl({ type: "sap.uxap.ObjectPageSection", id: "app::Obj--fe::FacetSection::GeneratedFacet3", props: { title: "Messages" }, methods: { getVisible: () => true } });
  installPage([sec]);
  expect(ui5Look({ compact: true, id: "Messages" })).toBe(ui5Look({ compact: true, id: "GeneratedFacet3" }));
  expect(ui5Look({ compact: true, id: "Messages" })).not.toBe("");
  expect(ui5Look({ compact: true, id: "Notes" })).toBe("");
});
