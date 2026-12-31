/**
 * How much of a Fiori page a view holds, and what stays reachable: the compact view leaves out or folds lines the agent
 * never uses (every control still resolves, and the guard still judges each); the full view is cut past FULL_CAP with
 * the ids that read the rest; a search reads the whole page, also what is scrolled away. Synthetic ids and controls
 * (test/helpers/fiori-fixtures.ts), some in the contract's fake Fiori tab.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { idOn } from "../../../src/act/batch.js";
import { normalizeAction } from "../../../src/guard/action.js";
import { diffViews } from "../../../src/view/diff.js";
import { decide, policyFromEnv } from "../../../src/guard/guard.js";
import { searchView } from "../../../src/view/query.js";
import { cutFull, FULL_CAP } from "../../../src/core/reads.js";
import { viewHandles } from "../../../src/surfaces/fiori/risk.js";
import { createServer } from "../../../src/mcp/server.js";
import { surfaceOf } from "../../contract/contract.js";
import { openFiori } from "../../contract/methods/fiori.js";
import { ORDER_EN } from "../../contract/scenario.js";
import { FakeControl, installPage, removePage } from "../../helpers/fiori-fixtures.js";
import { ui5Control } from "../../../src/surfaces/fiori/page/control.js";
import { ui5Look } from "../../../src/surfaces/fiori/page/look.js";

afterEach(removePage);

// ---- Line kinds the compact Fiori view leaves out or folds (bench 2026-12-08: never acted on in 88 runs): a split menu
// button's internals, a filter item's wrapper, the side menu toggle, type namespaces; disabled buttons share one line
// with their ids. The full view keeps every line. The guard reads controls, not lines: every control still resolves,
// and a disabled Save named from its DISABLED line is refused under SAP_WRITE=off like its whole id. Synthetic ids only.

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

// ---- The full view of a Fiori page, cut (bench 2026-12-07: full views of 70-97k characters, "exceeds maximum allowed
// tokens", then a detour through a saved file): past FULL_CAP characters it ends at a line, and a NOTE names the
// ids left out around the cut, each read with sap_look "id". Synthetic controls (test/helpers/fiori-fixtures.ts).

describe("cutFull", () => {
  test("a view that fits is given as it is", () => {
    expect(cutFull("a\nb", 10)).toBe("a\nb");
  });
  test("a longer one ends at a line, and names the control the cut is in and the outermost ones after it", () => {
    const view = ["PAGE X", "sap.m.Page id=page", "  sap.m.Text id=t1 text=\"aaaaaaaa\"", "  sap.ui.table.Table id=tbl", "    sap.ui.table.Row id=r1", "    sap.ui.table.Row id=r2", "  sap.m.Text id=t9", "sap.uxap.ObjectPageSection id=sec2", "  sap.m.Text id=t2 text=\"bbbbbbbb\"", "sap.uxap.ObjectPageSection id=sec3", "  sap.m.Text id=t3"].join("\n");
    const out = cutFull(view, 120);
    const lines = out.split("\n");
    expect(lines.at(-2)).toBe("    sap.ui.table.Row id=r1");
    expect(lines.at(-1)).toBe(
      `NOTE the full view has ${view.length} characters, cut after the first ${out.length - lines.at(-1)!.length - 1}: the cut is inside Table tbl: sap_look {"id":"tbl"} reads it whole (a table: add "rows"); after it come 3 more, each read by its id: t9, sec2, sec3.`,
    );
  });
  test("what comes after the cut is named at every level around it, in order; one id is said as one", () => {
    const view = ["PAGE X", "sap.m.Page id=page", "  sap.m.Text id=t1 text=\"aaaaaaaa\"", "  sap.ui.table.Table id=tbl", "    sap.ui.table.Row id=r1", "    sap.ui.table.Row id=r2", "  sap.m.Bar id=footerSave", "    sap.m.Button id=save", "sap.uxap.ObjectPageSection id=sec2"].join("\n");
    expect(cutFull(view, 120)).toEndWith(`the cut is inside Table tbl: sap_look {"id":"tbl"} reads it whole (a table: add "rows"); after it come 2 more, each read by its id: footerSave, sec2.`);
    const one = ["PAGE X", "sap.m.Page id=page", "  sap.m.Text id=t1 text=\"aaaaaaaa\"", "  sap.ui.table.Table id=tbl", "    sap.ui.table.Row id=r1", "    sap.ui.table.Row id=r2", "sap.uxap.ObjectPageSection id=sec2"].join("\n");
    expect(cutFull(one, 120)).toEndWith(`; after it comes one more, read by its id: sec2.`);
  });
});

describe("sap_look full on a Fiori page", () => {
  test("past FULL_CAP characters: cut, with the ids that read the rest", async () => {
    const o = await openFiori(ORDER_EN, "display");
    const controls: FakeControl[] = [];
    for (let i = 0; i < 400; i++) controls.push(new FakeControl({ type: "sap.m.Text", id: `app--text${i}`, props: { text: `Synthetic text number ${i} `.repeat(4) } }));
    o.world.controls = controls;
    o.world.draw = () => {};
    const whole = await o.driver.look({ compact: false });
    expect(whole.length).toBeGreaterThan(FULL_CAP);
    const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off" }), surfaces: [surfaceOf("fiori", o)] });
    const client = new Client({ name: "t", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const r = (await client.callTool({ name: "sap_look", arguments: { full: true } })) as { content: { text?: string }[] };
    const text = r.content.map((c) => c.text ?? "").join("\n");
    expect(text.length).toBeLessThan(FULL_CAP + 2000);
    expect(text).toContain(`NOTE the full view has ${whole.length.toLocaleString("en-US")} characters, cut after`);
    expect(text).toMatch(/after it come \d+ more, each read by its id: app--text\d+/);
  });
});

// ---- sap_look "query" on Fiori reads the whole page, also the part scrolled away (bench 2026-12-08, MD-01: 29 of 167
// searches missed a field drawn below the viewport; the agent scrolled and searched again). The reader's `page`
// mode keeps every control drawn, in the viewport or not, and marks those outside it; the plain view stays the
// viewport's. Synthetic UI5 (fiori-fixtures); no SAP.

describe("a search reads the whole page", () => {
  /** A control drawn at `top` px from the top of the viewport (900 px high in the fixture). */
  function at(c: FakeControl, top: number): FakeControl {
    if (c.dom) c.dom.getBoundingClientRect = () => ({ width: 100, height: 20, top, left: 10, bottom: top + 20, right: 110 });
    return c;
  }

  const input = (id: string, label: string, value: string, top: number) =>
    at(
      new FakeControl({
        type: "sap.m.Input",
        id,
        isA: ["sap.m.InputBase"],
        props: { value },
        methods: { getAriaLabelledBy: () => [`${id}-label`] } as never,
      }),
      top,
    );

  function page(): FakeControl[] {
    const label = (id: string, text: string) => new FakeControl({ type: "sap.m.Text", id: `${id}-label`, props: { text }, hidden: true });
    return [
      input("app--CustomerGroup::Field-input", "Customer Group", "01", 100),
      label("app--CustomerGroup::Field-input", "Customer Group"),
      input("app--AcctAssgmt::Field-input", "Account Assignment Group", "", 2100),
      label("app--AcctAssgmt::Field-input", "Account Assignment Group"),
      input("app--Above::Field-input", "Order Probability", "", -400),
      label("app--Above::Field-input", "Order Probability"),
    ];
  }

  test("the plain view is the viewport's; the page view also holds what is scrolled away, marked where it is", () => {
    installPage(page());
    const view = ui5Look({ compact: true });
    expect(view).toContain("CustomerGroup::Field-input");
    expect(view).not.toContain("AcctAssgmt");
    expect(view).not.toContain("#Above");
    const whole = ui5Look({ compact: true, page: true });
    const line = (id: string) => whole.split("\n").find((l) => l.includes(id)) ?? "";
    expect(line("CustomerGroup::Field-input")).not.toContain("off screen");
    expect(line("AcctAssgmt::Field-input")).toEndWith(" (off screen: below)");
    expect(line("Above::Field-input")).toEndWith(" (off screen: above)");
    // Searched: found, with the action that brings it into view.
    const hit = searchView(whole, "account assignment");
    expect(hit.found).toBe(1);
    expect(hit.text).toContain('{"do":"scroll","id":"AcctAssgmt::Field-input","how":"to"}');
  });
  test("the full view too", () => {
    installPage(page());
    expect(ui5Look({ compact: false })).not.toContain("AcctAssgmt");
    expect(ui5Look({ compact: false, page: true })).toMatch(/id=app--AcctAssgmt::Field-input .*\(off screen: below\)$/m);
  });
  test("a control read alone by its id is not marked: it is read whole as before", () => {
    installPage(page());
    expect(ui5Look({ compact: true, id: "AcctAssgmt::Field-input", page: true })).not.toContain("off screen");
  });
});
