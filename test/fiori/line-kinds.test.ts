/**
 * Line kinds the compact Fiori view leaves out or folds (bench 2026-12-08: never acted on in 88 runs): a split menu
 * button's internals, a filter item's wrapper, the side menu toggle, type namespaces; disabled buttons share one line
 * with their ids. The full view keeps every line. The guard reads controls, not lines: every control still resolves,
 * and a disabled Save named from its DISABLED line is refused under SAP_WRITE=off like its whole id. Synthetic ids only.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { idOn } from "../../src/batch.js";
import { normalizeAction } from "../../src/core/action.js";
import { diffViews } from "../../src/core/diff.js";
import { decide, policyFromEnv } from "../../src/core/guard.js";
import { viewHandles } from "../../src/fiori/risk.js";
import { ui5Control, ui5Look } from "../../src/fiori/ui5.js";
import { createServer } from "../../src/server.js";
import { surfaceOf } from "../contract/contract.js";
import { openFiori } from "../contract/methods/fiori.js";
import { ORDER_EN } from "../contract/scenario.js";
import { FakeControl, installPage, removePage } from "../helpers/fiori-fixtures.js";

afterEach(removePage);

const LR = "app.ex.lineitems.display";
const OBJ = "app.ex.obj::ObjectPage--";
const SAVE = `${OBJ}fe::FooterBar::StandardAction::Save`;
const btn = (id: string, text: string, enabled = true, more: Record<string, unknown> = {}) =>
  new FakeControl({ type: "sap.m.Button", id, isA: ["sap.m.Button"], props: { text, enabled, ...more }, handlers: { press: ["onPress"] } });

function page(): FakeControl[] {
  const exportId = `${LR}.SmartTableItems-btnExcelExport`;
  const menu = new FakeControl({ type: "sap.m.OverflowToolbarMenuButton", id: exportId, isA: ["sap.m.MenuButton", "sap.m.OverflowToolbarMenuButton"], props: { text: "Export", buttonMode: "Split", enabled: true }, handlers: { defaultAction: ["_onExport"] } });
  const split = new FakeControl({ type: "sap.m.SplitButton", id: `${exportId}-internalSplitBtn`, isA: ["sap.m.SplitButton"], tooltip: "Export Table", parent: menu });
  const main = new FakeControl({ type: "sap.m.Button", id: `${exportId}-internalSplitBtn-textButton`, isA: ["sap.m.Button"], props: { icon: "sap-icon://excel-attachment" }, parent: split });
  const arrow = new FakeControl({ type: "sap.m.Button", id: `${exportId}-internalSplitBtn-arrowButton`, isA: ["sap.m.Button"], tooltip: "Open Menu", parent: split });
  split._getArrowButton = () => arrow;
  const field = new FakeControl({ type: "sap.ui.comp.smartfilterbar.SFBMultiInput", id: `${LR}.SmartFilterBar-filterItemControl_BASIC-Customer`, isA: ["sap.m.MultiInput", "sap.m.InputBase"], props: { value: "", editable: true }, methods: { getTokens: () => [] } });
  const item = new FakeControl({ type: "sap.ui.comp.smartfilterbar.SmartFilterBarFilterGroupItem", id: "__item51", isA: ["sap.ui.comp.filterbar.FilterItem", "sap.ui.comp.filterbar.FilterGroupItem"], props: { label: "Customer" }, methods: { getControl: () => field } });
  const label = new FakeControl({ type: "sap.m.Label", id: "__label7", isA: ["sap.m.Label"], props: { text: "Customer" }, methods: { getLabelFor: () => field.getId() } });
  return [
    new FakeControl({ type: "sap.ushell.gen.ui5.webcomponents.dist.Button", id: "sideMenuExpandCollapseBtn", isA: ["sap.m.Button"], tooltip: "Open Menu", handlers: { press: ["toggle"] } }),
    new FakeControl({ type: "sap.m.Button", id: "backBtn", isA: ["sap.m.Button"], tooltip: "Back", handlers: { press: ["navBack"] } }),
    label,
    item,
    field,
    btn(`${LR}.ChangeButton`, "Edit Line Items", false),
    btn(`${LR}.ButtonBlockDunning`, "Block for Dunning", false),
    btn(`${LR}.ButtonCreate`, "Create"),
    menu,
    split,
    main,
    arrow,
    btn(SAVE, "Save", false),
  ];
}

describe("the compact view leaves out lines the agent never uses; the full view keeps them", () => {
  test("split internals, the filter item wrapper and the side menu toggle have no line; Back stays", () => {
    installPage(page());
    const view = ui5Look({ compact: true });
    expect(view).not.toContain("SplitButton");
    expect(view).not.toContain("textButton");
    expect(view).not.toContain("FilterGroupItem");
    expect(view).not.toContain("sideMenuExpandCollapseBtn");
    expect(view).toContain('Button #backBtn tooltip="Back"');
    // The menu button's line names its arrow: a press runs Export, the arrow opens its menu.
    expect(view).toContain('OverflowToolbarMenuButton #btnExcelExport "Export" (menu: #arrowButton)');
    // The field's line carries the wrapper's label, and its class without the namespace.
    expect(view).toContain('SFBMultiInput #Customer "Customer":');
    const full = ui5Look({ compact: false });
    for (const s of ["sap.m.SplitButton", "internalSplitBtn-textButton", "internalSplitBtn-arrowButton", "SmartFilterBarFilterGroupItem", "sideMenuExpandCollapseBtn", "sap.ui.comp.smartfilterbar.SFBMultiInput"]) expect([s, full.includes(s)]).toEqual([s, true]);
    expect(full.match(/\(disabled\)/g)?.length).toBe(3);
  });

  test("a filter item whose field has no label of its own keeps its line", () => {
    const field = new FakeControl({ type: "sap.m.Input", id: "fb-filterItemControl_BASIC-Plant", isA: ["sap.m.InputBase"], props: { value: "", editable: true } });
    const item = new FakeControl({ type: "sap.ui.comp.filterbar.FilterGroupItem", id: "__item9", isA: ["sap.ui.comp.filterbar.FilterItem"], props: { label: "Plant" }, methods: { getControl: () => field } });
    installPage([item, field]);
    expect(ui5Look({ compact: true })).toContain('FilterGroupItem #__item9 label="Plant"');
  });

  test("disabled buttons under one parent share a line with their ids; another parent has its own", () => {
    const controls = page();
    installPage(controls);
    const lines = ui5Look({ compact: true }).split("\n");
    expect(lines).toContain('DISABLED #ChangeButton "Edit Line Items", #ButtonBlockDunning "Block for Dunning", #Save "Save"');
    expect(lines).toContain('Button #ButtonCreate "Create"');
    expect(lines.filter((l) => l.includes("(disabled)"))).toEqual([]);
    // Save in a footer (another emitted parent): a line of its own, at the footer's depth.
    const footer = new FakeControl({ type: "sap.m.OverflowToolbar", id: `${OBJ}fe::FooterBar`, props: { text: "Footer" } });
    const save = controls.find((c) => c.getId() === SAVE) as FakeControl;
    (save.dom as unknown as { parentElement: unknown }).parentElement = footer.dom;
    installPage([...controls.filter((c) => c !== save), footer, save]);
    const two = ui5Look({ compact: true }).split("\n");
    expect(two).toContain('DISABLED #ChangeButton "Edit Line Items", #ButtonBlockDunning "Block for Dunning"');
    expect(two).toContain('  DISABLED #Save "Save"');
  });

  test("the view is shorter, and every control still resolves by its handle and by its whole id", () => {
    const controls = page();
    installPage(controls);
    const view = ui5Look({ compact: true });
    const handles = viewHandles(view).map((h) => h.id);
    for (const h of ["ChangeButton", "ButtonBlockDunning", "Save", "arrowButton", "btnExcelExport", "Customer", "backBtn"]) expect([h, handles.includes(h)]).toEqual([h, true]);
    for (const h of handles) expect([h, ui5Control({ handle: h, op: "facts" }).facts !== undefined]).toEqual([h, true]);
    for (const c of controls) expect(ui5Control({ handle: c.getId(), op: "facts" }).id).toBe(c.getId());
    // The arrow named on the menu button's line only opens the menu; the menu button runs the export.
    expect(ui5Control({ handle: "arrowButton", op: "facts" }).facts?.menuOnly).toBe(true);
    expect(ui5Control({ handle: "btnExcelExport", op: "facts" }).facts?.menuOnly).toBe(false);
    // A batch goes on to an id named inside a DISABLED line or a "(menu: #x)".
    for (const id of ["ButtonBlockDunning", "Save", "arrowButton"]) expect([id, idOn(`FIORI  A  system S/1  user U\n${view}`, id)]).toEqual([id, true]);
  });
});

test("a button that comes on is a new line, and the DISABLED line changes in place", () => {
  const head = "FIORI  A-display  system S4D/100  user U\nPAGE Items (#A-display)\n";
  const before = `${head}Input #Customer "Customer": "17"\nDISABLED #ChangeButton "Edit Line Items", #createDelivery "Create Delivery"\nButton #btnGo "Go"`;
  const after = `${head}Input #Customer "Customer": "17"\nDISABLED #ChangeButton "Edit Line Items"\nButton #createDelivery "Create Delivery"\nButton #btnGo "Go"`;
  const d = diffViews(before, after).text;
  expect(d).toContain('~ DISABLED #ChangeButton "Edit Line Items"');
  expect(d).toContain('+ Button #createDelivery "Create Delivery"');
  expect(d).not.toContain("- DISABLED");
});

test("each DISABLED line pairs with itself: a group that goes away leaves the others unchanged", () => {
  const head = "FIORI  A-display  system S4D/100  user U\nPAGE Items (#A-display)\n";
  const before = `${head}Toolbar #hdrTb\n  DISABLED #Edit "Edit", #Delete "Delete"\nInput #Customer "Customer": "17"\nToolbar #ftr\n  DISABLED #Save "Save", #Post "Post"`;
  const after = `${head}Toolbar #hdrTb\n  Button #Edit "Edit"\n  Button #Delete "Delete"\nInput #Customer "Customer": "17"\nToolbar #ftr\n  DISABLED #Save "Save", #Post "Post"`;
  const d = diffViews(before, after).text;
  expect(d).toContain('+   Button #Edit "Edit"');
  expect(d).toContain('+   Button #Delete "Delete"');
  expect(d).toContain('-   DISABLED #Edit "Edit", #Delete "Delete"');
  expect(d).not.toContain("#Save");
});

describe("a disabled Save, named from its DISABLED line, is judged as Save (SAP_WRITE=off)", () => {
  test("refused like its whole id, by itself and in a batch; nothing is clicked", async () => {
    const o = await openFiori(ORDER_EN, "draft");
    o.world.controls = page();
    installPage(o.world.controls as FakeControl[]);
    expect(ui5Look({ compact: true })).toContain('#Save "Save"');
    const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off" }), surfaces: [surfaceOf("fiori", o)] });
    const client = new Client({ name: "t", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const act = async (args: Record<string, unknown>) => {
      const r = (await client.callTool({ name: "sap_act", arguments: args })) as { isError?: boolean; content: { text?: string }[] };
      return { error: r.isError === true, text: r.content.map((c) => c.text ?? "").join("\n") };
    };
    for (const id of ["Save", "#Save", SAVE]) {
      const r = await act({ do: "press", id });
      expect([id, r.error, r.text.includes("writes are off")]).toEqual([id, true, true]);
      const batch = await act({ actions: [{ do: "press", id }] });
      expect([id, batch.error]).toEqual([id, true]);
    }
    expect(o.sent()).toEqual([]);
    const off = policyFromEnv({ SAP_WRITE: "off" });
    const byShort = normalizeAction({ do: "press", id: "Save" });
    const judged = await o.driver.assess(byShort);
    expect([judged.risk, judged.resolved, decide(off, byShort, judged).run]).toEqual(["commit", SAVE, false]);
  });
});
