/**
 * Short Fiori ids: the compact view writes the shortest tail of each id, cut at "-", ":" or ".", that names the
 * control (bench 2026-12-08: ids were 28-39% of a view's tokens, 57% in a value help). An action takes the short or
 * the whole id; the driver reads the control once, and the server acts on it by its whole id, so the control acted on
 * is the one the guard judged. A handle several controls answer to is refused with each of them. Synthetic ids only.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { idOn } from "../../../src/act/batch.js";
import { normalizeAction } from "../../../src/guard/action.js";
import { sameControl } from "../../../src/view/diff.js";
import { asJudged, decide, policyFromEnv } from "../../../src/guard/guard.js";
import { FioriDriver } from "../../../src/surfaces/fiori/driver.js";
import { parseTest } from "../../../src/view/format.js";
import { recorderOptionsFromEnv } from "../../../src/record/recorder.js";
import { createServer } from "../../../src/mcp/server.js";
import { surfaceOf } from "../../contract/contract.js";
import { openFiori } from "../../contract/methods/fiori.js";
import { ORDER_EN } from "../../contract/scenario.js";
import { soListAfterTile } from "../../fixtures/fiori-views.js";
import { FakeControl, installPage, removePage } from "../../helpers/fiori-fixtures.js";
import { tempDirs } from "../../helpers/tmp.js";
import { ui5RowOf } from "../../../src/surfaces/fiori/page/rows.js";
import { ui5Control } from "../../../src/surfaces/fiori/page/control.js";
import { ui5Look } from "../../../src/surfaces/fiori/page/look.js";

const tmp = tempDirs();

afterEach(removePage);

const OBJ = "com.example.journal::JournalEntryObjectPage--";
const NS = "com.example.journal.v0001";
const LR = "app.ex.lineitems.display";
const button = (id: string, text: string, handlers: string[] = ["onPress"]) => new FakeControl({ type: "sap.m.Button", id, isA: ["sap.m.Button"], props: { text, enabled: true }, handlers: { press: handlers } });

/** A page with long ids: footer actions, bound actions sharing their type's tail, a list report's toolbar, a value help. */
function page(): FakeControl[] {
  return [
    button(`${OBJ}fe::FooterBar::StandardAction::Save`, "Save"),
    button(`${OBJ}fe::FooterBar::DataFieldForAction::${NS}.Post::${NS}.JournalEntryType`, "Post"),
    button(`${OBJ}fe::FooterBar::DataFieldForAction::${NS}.Reverse::${NS}.JournalEntryType`, "Reverse"),
    button(`${LR}.SmartTable-btnDelete`, "Delete"),
    button(`${LR}.SmartFilterBar-btnGo`, "Go"),
    new FakeControl({ type: "sap.m.Title", id: `${LR}.SmartFilterBar-filterItemControl${LR}.DocumentGroup-DocumentDate-valueHelpDialog-title`, props: { text: "Journal Entry Date" } }),
    new FakeControl({ type: "sap.m.Input", id: `${LR}.SmartFilterBar-filterItemControl_BASIC-Customer`, isA: ["sap.m.InputBase"], props: { value: "", editable: true } }),
  ];
}
const SAVE = `${OBJ}fe::FooterBar::StandardAction::Save`;
const POST = `${OBJ}fe::FooterBar::DataFieldForAction::${NS}.Post::${NS}.JournalEntryType`;
const DELETE = `${LR}.SmartTable-btnDelete`;
const GO = `${LR}.SmartFilterBar-btnGo`;

describe("the compact view writes the shortest tail that names the control", () => {
  test("cut at a dot, a dash or a colon; a tail two ids share grows until it is unique", () => {
    installPage(page());
    const view = ui5Look({ compact: true });
    expect(view).toContain('Button #Save "Save"');
    expect(view).toContain(`Button #Post::${NS}.JournalEntryType "Post"`);
    expect(view).toContain('Button #btnDelete "Delete"');
    expect(view).toContain('Button #btnGo "Go"');
    expect(view).toContain('Title #title "Journal Entry Date"');
    expect(view).toContain("Input #Customer");
    // About 40% of the characters of these ids, and every one is still a part of its id.
    expect(view.length).toBeLessThan(ui5Look({ compact: false }).length);
  });

  test("every handle of the view names its own control, and the whole id names it too", () => {
    const controls = page();
    // Ids that share tails at each kind of cut: rows and their cells, two tables, two dialogs' OK buttons.
    for (const t of ["items", "notes"])
      for (let r = 0; r < 3; r++) {
        const row = new FakeControl({ type: "sap.m.ColumnListItem", id: `${OBJ}fe::table::${t}::LineItem-__clone${r}`, isA: ["sap.m.ListItemBase"], props: { type: "Navigation" } });
        controls.push(row, new FakeControl({ type: "sap.m.Text", id: `__text${t}${r}-__clone${r}`, parent: row, props: { text: `${t} ${r}` } }));
      }
    controls.push(button("__dialog1-ok", "OK"), button("__dialog2-ok", "OK"), button("a.b.c::ok", "OK"));
    installPage(controls);
    const view = ui5Look({ compact: true });
    const handles = [...new Set([...view.matchAll(/ #(\S+)/g)].map((m) => m[1] as string))];
    expect(handles.length).toBeGreaterThan(15);
    const named = new Set<string>();
    for (const h of handles) {
      const id = ui5Control({ handle: h, op: "facts" }).id ?? "";
      // A handle is a tail of its id, cut where a part of the id begins; no two handles name the same control.
      expect([h, id === h || (id.endsWith(h) && /[-:.]/.test(id.charAt(id.length - h.length - 1)))]).toEqual([h, true]);
      expect(named.has(id)).toBe(false);
      named.add(id);
    }
    for (const c of controls) expect(ui5Control({ handle: c.getId(), op: "facts" }).id).toBe(c.getId());
  });

  test("a handle stays the same while the app is the same and it still names the control", () => {
    const x = button("app--page1-btnSave", "Save");
    const y = button("app--page2-btnSave", "Save");
    installPage([x, y]);
    expect(ui5Look({ compact: true })).toContain('Button #page1-btnSave "Save"');
    // The other one is gone from the screen: "btnSave" would name this one alone now, but its handle stays.
    y.dom = null;
    expect(ui5Look({ compact: true })).toContain('Button #page1-btnSave "Save"');
    expect(ui5Control({ handle: "btnSave", op: "facts" }).facts?.id).toBe("app--page1-btnSave");
    // Another app: handles start over.
    (globalThis as unknown as { location: { hash: string } }).location.hash = "#Other-display";
    expect(ui5Look({ compact: true })).toContain('Button #btnSave "Save"');
  });

  test("the in-page functions resolve ids with the same code", () => {
    const block = (file: string, fn: string) => {
      const src = readFileSync(new URL(file, import.meta.url), "utf8");
      const body = src.slice(src.indexOf(`export function ${fn}(`));
      const a = body.indexOf("  // ---- ids: this block is the same");
      const b = body.indexOf("  // ---- end of ids", a);
      expect(a > 0 && b > a).toBe(true);
      return body
        .slice(a, b)
        .split("\n")
        .map((l) => l.trim())
        .join("\n");
    };
    const look = block("../../../src/surfaces/fiori/page/look.ts", "ui5Look");
    expect(block("../../../src/surfaces/fiori/page/control.ts", "ui5Control")).toBe(look);
    expect(block("../../../src/surfaces/fiori/page/rows.ts", "ui5RowOf")).toBe(look);
  });
});

// The Go button's short id changed after a value help closed (btnGo -> listReportFilter-btnGo; field test 2026-12-13).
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

describe("a handle several controls answer to", () => {
  test("is refused with each of them, by ui5Control and ui5RowOf; the look reads nothing", () => {
    installPage(page());
    const r = ui5Control({ handle: `${NS}.JournalEntryType`, op: "click" });
    expect(r.status).toBe("SEVERAL");
    expect(r.several).toEqual([`Button #Post::${NS}.JournalEntryType "Post"`, `Button #Reverse::${NS}.JournalEntryType "Reverse"`]);
    expect(ui5Look({ compact: true, id: "JournalEntryType" })).toBe("");
    expect(ui5RowOf({ handle: "JournalEntryType", row: 0 })).toEqual({ why: '"JournalEntryType" names 2 controls, not one table: use the id of the table from sap_look' });
  });
});

describe("the guard judges the control the short id names (SAP_WRITE=off)", () => {
  async function server(env: Record<string, string>) {
    const o = await openFiori(ORDER_EN, "draft");
    o.world.controls = page();
    const { server } = createServer({ policy: policyFromEnv(env), surfaces: [surfaceOf("fiori", o)] });
    const client = new Client({ name: "t", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const act = async (args: Record<string, unknown>) => {
      const r = (await client.callTool({ name: "sap_act", arguments: args })) as { isError?: boolean; content: { text?: string }[] };
      return { error: r.isError === true, text: r.content.map((c) => c.text ?? "").join("\n") };
    };
    return { o, act };
  }

  test("the driver reads the control once: same risk as the whole id, and the act goes to the whole id", async () => {
    const o = await openFiori(ORDER_EN, "draft");
    o.world.controls = page();
    const off = policyFromEnv({ SAP_WRITE: "off" });
    for (const [short, whole] of [
      ["Save", SAVE],
      [`Post::${NS}.JournalEntryType`, POST],
      ["btnDelete", DELETE],
      ["btnGo", GO],
    ]) {
      const byShort = normalizeAction({ do: "press", id: short });
      const byWhole = normalizeAction({ do: "press", id: whole });
      const a = await o.driver.assess(byShort);
      const b = await o.driver.assess(byWhole);
      expect([short, a.risk, a.reason, a.resolved]).toEqual([short, b.risk, b.reason, whole]);
      expect(asJudged(byShort, a).id).toBe(whole);
      expect(decide(off, byShort, a).run).toBe(decide(off, byWhole, b).run);
    }
  });

  test("Save, Post and Delete by their short ids are refused as by their whole ids; nothing is clicked", async () => {
    const { o, act } = await server({ SAP_WRITE: "off" });
    for (const [short, whole] of [
      ["Save", SAVE],
      [`Post::${NS}.JournalEntryType`, POST],
      ["btnDelete", DELETE],
      ["#btnDelete", DELETE],
    ]) {
      const s = await act({ do: "press", id: short });
      const w = await act({ do: "press", id: whole });
      expect([short, s.error, w.error]).toEqual([short, true, true]);
      expect(s.text).toContain("writes are off");
      expect(w.text).toContain("writes are off");
      // In a batch too.
      const batch = await act({ actions: [{ do: "press", id: short }] });
      expect([short, batch.error, batch.text.includes("was refused")]).toEqual([short, true, true]);
    }
    expect(o.sent()).toEqual([]);
  });

  test("a read by its short id runs on the whole id; the answer says the id as written", async () => {
    const { o, act } = await server({ SAP_WRITE: "off" });
    const r = await act({ do: "press", id: "btnGo" });
    expect(r.error).toBe(false);
    expect(o.sent()).toEqual([`click ${GO}`]);
    expect(r.text).not.toContain("you wrote");
    expect(r.text).not.toContain(GO);
  });

  test("with writes on, Save by its short id clicks Save", async () => {
    const { o, act } = await server({ SAP_WRITE: "on" });
    const r = await act({ do: "press", id: "Save" });
    expect(r.error).toBe(false);
    expect(o.sent()).toEqual([`click ${SAVE}`]);
  });

  test("a handle two buttons answer to is refused with both, and nothing is clicked", async () => {
    const { o, act } = await server({ SAP_WRITE: "on" });
    const r = await act({ do: "press", id: "JournalEntryType" });
    expect(r.error).toBe(true);
    expect(r.text).toContain(`"JournalEntryType" names several controls: Button #Post::${NS}.JournalEntryType "Post", Button #Reverse::${NS}.JournalEntryType "Reverse". Nothing was done.`);
    expect(o.sent()).toEqual([]);
  });
});

test("a field the agent entered by its short id is the view's line of it (set by SAP is not said of it)", () => {
  expect(sameControl("Customer", `${LR}.SmartFilterBar-filterItemControl_BASIC-Customer`)).toBe(true);
  expect(sameControl("btnGo", GO)).toBe(true);
  expect(sameControl("Go", GO)).toBe(false);
  expect(sameControl("tnGo", GO)).toBe(false);
});

test("a batch goes on to a step whose id the next screen shows, short or whole", () => {
  const view = `FIORI  App-display  system S4D/100  user U\nPAGE Items (#App-display)\nButton #btnGo "Go"\nInput #Customer "Customer":`;
  for (const id of ["btnGo", "#btnGo", GO, "SmartFilterBar-btnGo", `${LR}.SmartFilterBar-filterItemControl_BASIC-Customer`]) expect([id, idOn(view, id)]).toEqual([id, true]);
  for (const id of ["tnGo", "Go", "Customers"]) expect([id, idOn(view, id)]).toEqual([id, false]);
});

/** The view of the live test of 2026-11-23 (S/4 2025) after its call 48, laid out as it was (test/fixtures/fiori-views.ts). */
const VIEWS: Record<string, string> = { "048": soListAfterTile };
const live = (n: string): string => VIEWS[n] ?? "";

describe("Batch: an id of a Fiori view, sent without #", () => {
  test("after a tile press the next step's id is on the new app (live #48)", () => {
    const v = live("048");
    expect(idOn(v, "SalesOrder-inner")).toBe(true);
    expect(idOn(v, "#SalesOrder-inner")).toBe(true);
    expect(idOn(v, "SalesOrderManage-btnSearch")).toBe(true);
    // The full id, or a longer tail of it, names the same control (the driver finds it by any tail).
    expect(idOn(v, "cus.sd.salesorderv2.manage::SalesOrderManageList--fe::FilterBar::SalesOrderManage::FilterField::SalesOrder-inner")).toBe(true);
    expect(idOn(v, "Supplier-inner")).toBe(false);
    expect(idOn(v, "Order-inner")).toBe(false);
  });
});

/** A list report's table with rows and their cells; `tables` of them, each with its own rows. */
function table(id: string, rows = 2): FakeControl[] {
  const items: FakeControl[] = [];
  const out: FakeControl[] = [];
  const t = new FakeControl({ type: "sap.m.Table", id, isA: ["sap.m.ListBase"], props: { headerText: "Items" }, methods: { getItems: () => items } });
  out.push(t);
  for (let r = 0; r < rows; r++) {
    const row = new FakeControl({ type: "sap.m.ColumnListItem", id: `${id}:ColumnListItem-__clone${19 + r}`, isA: ["sap.m.ListItemBase"], parent: t, props: { type: "Navigation" }, handlers: { press: ["onItemPress"] } });
    items.push(row);
    out.push(row, new FakeControl({ type: "sap.m.Text", id: `__text35-__clone${19 + r}`, parent: row, props: { text: `Order ${r}` } }), new FakeControl({ type: "sap.m.Input", id: `__input7-__clone${19 + r}`, isA: ["sap.m.InputBase"], parent: row, props: { value: "1", editable: true } }));
  }
  return out;
}
const TABLE = `${LR}.SmartTable-itemsTable`;

describe("a row's clone number names the row (bench 2026-12-09: refused in 5 of 88 runs)", () => {
  test("a row and the controls in it: the row; two tables' rows: several", () => {
    installPage(table(TABLE));
    const r = ui5Control({ handle: "__clone19", op: "facts" });
    expect([r.status, r.id]).toEqual(["FACTS", `${TABLE}:ColumnListItem-__clone19`]);
    // A cell's own handle still names the cell.
    expect(ui5Control({ handle: "__text35-__clone19", op: "facts" }).id).toBe("__text35-__clone19");
    installPage([...table(TABLE), ...table(`${LR}.Other-notesTable`)]);
    expect(ui5Control({ handle: "__clone19", op: "facts" }).status).toBe("SEVERAL");
  });

  test("pressed by its clone number under SAP_WRITE=off: the row is opened, as by its whole id", async () => {
    const o = await openFiori(ORDER_EN, "draft");
    o.world.controls = table(TABLE);
    const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off" }), surfaces: [surfaceOf("fiori", o)] });
    const client = new Client({ name: "t", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const r = (await client.callTool({ name: "sap_act", arguments: { do: "press", id: "__clone19" } })) as { isError?: boolean };
    expect(r.isError).not.toBe(true);
    expect(o.sent()).toEqual([`click ${TABLE}:ColumnListItem-__clone19`]);
  });
});

describe("a table's short id with a row or a column is resolved once, before the guard", () => {
  test("judged as by the whole id; acted on by the whole id with its row and column", async () => {
    const o = await openFiori(ORDER_EN, "draft");
    o.world.controls = [...table(TABLE), button(SAVE, "Save")];
    const off = policyFromEnv({ SAP_WRITE: "off" });
    for (const more of [{ do: "set", row: 0, col: "Qty", value: "3" }, { do: "press", row: 1 }, { do: "select", row: 0 }]) {
      const byShort = normalizeAction({ ...more, id: "itemsTable" });
      const byWhole = normalizeAction({ ...more, id: TABLE });
      const a = await o.driver.assess(byShort);
      const b = await o.driver.assess(byWhole);
      expect([more.do, a.risk, a.reason, a.resolved, a.named]).toEqual([more.do, b.risk, b.reason, TABLE, true]);
      const acting = asJudged(byShort, a);
      expect(acting).toEqual({ ...byShort, id: TABLE });
      expect(decide(off, byShort, a).run).toBe(decide(off, byWhole, b).run);
    }
  });
});

describe("sap_history and recordings keep the handle the agent wrote", () => {
  test("press by handle: the history's action and sdk line, and the recorded step, say the handle; its target the whole id", async () => {
    const dir = await tmp("saprec-");
    const o = await openFiori(ORDER_EN, "draft");
    o.world.controls = [button("__xmlview3--btnGo", "Go")];
    const { server } = createServer({ recordTools: true, policy: policyFromEnv({ SAP_WRITE: "off" }), surfaces: [surfaceOf("fiori", o)], record: recorderOptionsFromEnv({ SAP_RECORD_DIR: dir }, "test"), pollMs: 5 });
    const client = new Client({ name: "t", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const call = async (name: string, args: Record<string, unknown>) => ((await client.callTool({ name, arguments: args })) as { content: { text?: string }[] }).content.map((c) => c.text ?? "").join("\n");
    await call("sap_record", { op: "start", name: "go" });
    await call("sap_act", { do: "press", id: "btnGo" });
    await call("sap_act", { actions: [{ do: "press", id: "btnGo" }] });
    expect(o.sent()).toEqual(["click __xmlview3--btnGo", "click __xmlview3--btnGo"]);
    const history = JSON.parse(await call("sap_history", { includeSdk: true }));
    expect(history.entries.map((e: { action: { id: string } }) => e.action.id)).toEqual(["btnGo", "btnGo"]);
    expect(JSON.stringify(history)).toContain('await sap.press(\\"btnGo\\")');
    expect(JSON.stringify(history)).not.toContain("__xmlview3");
    await call("sap_record", { op: "stop" });
    const files = (await readdir(dir)).filter((f) => f.endsWith(".json"));
    const test = parseTest(await readFile(join(dir, files[0] as string), "utf8"));
    expect(test.steps.map((s) => [s.action?.id, s.target?.id])).toEqual([
      ["btnGo", "__xmlview3--btnGo"],
      ["btnGo", "__xmlview3--btnGo"],
    ]);
  });
});

describe("a handle the app's frame and the launchpad's frame both answer to", () => {
  async function twoFrames() {
    const app = await openFiori(ORDER_EN, "draft");
    const shell = await openFiori(ORDER_EN, "draft");
    app.world.controls = [button("__xmlview1--page-icon", "Icon"), button("__xmlview1--btnGo", "Go")];
    shell.world.controls = [button("shell-header-icon", "Home")];
    const appTab = app.world.tab() as unknown as { page: { mainFrame: () => unknown } };
    const shellTab = shell.world.tab() as unknown as { id: string; title: string; url: string; page: Record<string, unknown> & { mainFrame: () => unknown } };
    const top = shellTab.page.mainFrame();
    const inner = appTab.page.mainFrame();
    const page = { ...shellTab.page, frames: () => [top, inner], mainFrame: () => top };
    const driver = new FioriDriver({ ...shellTab, page } as never, { id: "chrome:T1", surface: "fiori", where: "browser tab 1" }, 1, { recordReplay: false, idleTimeoutMs: 2000 });
    await driver.refresh();
    return { driver, sent: () => [...shell.sent(), ...app.sent()] };
  }

  test("is refused with the control of each frame; the whole id and a handle of one frame alone run", async () => {
    const { driver, sent } = await twoFrames();
    const err = await driver.assess(normalizeAction({ do: "press", id: "icon" })).catch((e: Error) => e.message);
    expect(err).toContain('"icon" names several controls: Button #shell-header-icon "Home", Button #__xmlview1--page-icon "Icon"');
    await expect(driver.act(normalizeAction({ do: "press", id: "icon" }))).rejects.toThrow();
    expect(sent()).toEqual([]);
    const whole = await driver.assess(normalizeAction({ do: "press", id: "shell-header-icon" }));
    expect(whole.resolved).toBeUndefined();
    const go = await driver.assess(normalizeAction({ do: "press", id: "btnGo" }));
    expect(go.resolved).toBe("__xmlview1--btnGo");
    await driver.act(normalizeAction({ do: "press", id: "__xmlview1--btnGo" }));
    expect(sent()).toEqual(["click __xmlview1--btnGo"]);
  });
});
