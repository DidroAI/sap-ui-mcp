/**
 * Recording a person (SAP-234) on real OpenUI5 controls: a field with a value help (a dialog whose field and OK have
 * ids UI5 generates), a dropdown, a checkbox with a generated id, Go, a table whose rows have generated ids, and a Save
 * with a generated id that shows a toast. Clicks and keys come from Chromium as a person's do. The recording is then
 * replayed through the guard in the page loaded again, where UI5 numbers its ids anew: with writes off it stops
 * PREPARED at the Save, with writes on the Save runs once.
 *
 * Development only: it loads OpenUI5 from a CDN, so no CI job runs it; test/surfaces/fiori/person-chrome.test.ts runs the
 * listeners on a synthetic page, and test/record/fiori-person.test.ts the recording. Run it when surfaces/fiori/person.ts changes:
 *
 *   SAP_TEST_CHROME=/path/to/chrome SAP_TEST_UI5_CDN=https://sdk.openui5.org/1.120.30 bun test ./scripts/dev/fiori-person-ui5.test.ts
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BrowserContext, Page } from "playwright-core";
import type { ChromeTab } from "../../src/surfaces/browser/chrome.js";
import { policyFromEnv } from "../../src/guard/guard.js";
import { FioriDriver } from "../../src/surfaces/fiori/driver.js";
import type { SapTest } from "../../src/view/format.js";
import { Recorder } from "../../src/record/recorder.js";
import { replay } from "../../src/record/replay.js";
import { openTestPage } from "../../test/helpers/shared-chrome.js";

const CDN = process.env.SAP_TEST_UI5_CDN ?? "";

// `skip`: generated ids start further on, as after other apps ran in the tab.
const UI5 = (skip: number) => `<!doctype html><title>Manage Orders</title>
<script id="sap-ui-bootstrap" src="${CDN}/resources/sap-ui-core.js" data-sap-ui-libs="sap.m" data-sap-ui-async="true" data-sap-ui-compatVersion="edge"></script>
<body class="sapUiBody"><div id="content"></div><script>
sap.ui.getCore().attachInit(() => sap.ui.require(["sap/m/Input", "sap/m/Label", "sap/m/Select", "sap/ui/core/Item", "sap/m/CheckBox", "sap/m/Button", "sap/m/Dialog", "sap/m/Table", "sap/m/Column", "sap/m/ColumnListItem", "sap/m/Text", "sap/m/MessageToast", "sap/m/VBox"], (Input, Label, Select, Item, CheckBox, Button, Dialog, Table, Column, ColumnListItem, Text, MessageToast, VBox) => {
  for (let i = 0; i < ${skip}; i++) new Text().destroy();
  window.saved = 0;
  const customer = new Input("v--customer", { showValueHelp: true });
  const typed = new Input();
  const dialog = new Dialog("v--customer-valueHelpDialog", { title: "Select Customer", content: [new Label({ text: "Customer", labelFor: typed }), typed], beginButton: new Button({ text: "OK", press: () => { customer.setValue(typed.getValue()); dialog.close(); } }) });
  customer.attachValueHelpRequest(() => dialog.open());
  const opened = new Text("v--opened");
  const rows = [["4500001", "C1"], ["4500002", "C2"]];
  const table = new Table("v--list", { columns: [new Column({ header: new Text({ text: "Order" }) }), new Column({ header: new Text({ text: "Customer" }) })],
    items: rows.map(([o, c]) => new ColumnListItem({ type: "Navigation", cells: [new Text({ text: o }), new Text({ text: c })], press: () => opened.setText("Opened " + o) })) });
  const note = new Input("v--note");
  new VBox({ items: [
    new Label({ text: "Order", labelFor: "v--order" }), new Input("v--order"),
    new Label({ text: "Customer", labelFor: customer }), customer,
    new Label({ text: "Status", labelFor: "v--status" }), new Select("v--status", { items: [new Item({ key: "O", text: "Open" }), new Item({ key: "C", text: "Closed" })] }),
    new CheckBox({ text: "Blocked only" }),
    new Button("v--go", { text: "Go" }),
    table, opened,
    new Label({ text: "Note", labelFor: note }), note,
    new Button({ text: "Save", type: "Emphasized", press: () => { window.saved++; MessageToast.show("Order 4500001 saved", { duration: 10000 }); } }),
  ] }).placeAt("content");
  // The launchpad's part a replay's clean start asks (open reloads the tab at the app's address).
  sap.ushell = { Container: { getDirtyFlag: () => false, getService: () => ({ getCurrentApplication: () => ({ homePage: false }) }) } };
  window.ready = true;
}));
</script></body>`;

// A filter of tokens with suggestions, a search field, a checkbox for the keyboard, a grid table with row selectors.
const MORE = `<!doctype html><title>More Orders</title>
<script id="sap-ui-bootstrap" src="${CDN}/resources/sap-ui-core.js" data-sap-ui-libs="sap.m,sap.ui.table" data-sap-ui-async="true" data-sap-ui-compatVersion="edge"></script>
<body class="sapUiBody"><div id="content"></div><script>
sap.ui.getCore().attachInit(() => sap.ui.require(["sap/m/MultiInput", "sap/m/Label", "sap/ui/core/Item", "sap/m/SearchField", "sap/m/CheckBox", "sap/ui/table/Table", "sap/ui/table/Column", "sap/m/Text", "sap/ui/model/json/JSONModel", "sap/m/VBox"], (MultiInput, Label, Item, SearchField, CheckBox, Table, Column, Text, JSONModel, VBox) => {
  const supplier = new MultiInput("v--supplier", { showSuggestion: true, showValueHelp: false, suggestionItems: [new Item({ key: "1000", text: "Acme Corp" }), new Item({ key: "2000", text: "Beta Ltd" })] });
  const grid = new Table("v--grid", { selectionMode: "MultiToggle", visibleRowCount: 3, columns: [new Column({ label: new Label({ text: "Order" }), template: new Text({ text: "{o}" }) }), new Column({ label: new Label({ text: "Customer" }), template: new Text({ text: "{c}" }) })], rows: "{/rows}" });
  grid.setModel(new JSONModel({ rows: [{ o: "4500001", c: "C1" }, { o: "4500002", c: "C2" }, { o: "4500003", c: "C3" }] }));
  new VBox({ items: [new Label({ text: "Supplier", labelFor: supplier }), supplier, new SearchField("v--search"), new CheckBox("v--closed", { text: "Include closed" }), grid] }).placeAt("content");
  sap.ushell = { Container: { getDirtyFlag: () => false, getService: () => ({ getCurrentApplication: () => ({ homePage: false }) }) } };
  window.ready = true;
}));
</script></body>`;

describe.skipIf(!process.env.SAP_TEST_CHROME || !CDN)("Fiori: a person's picks and keys on real OpenUI5", () => {
  let context: BrowserContext;
  let page: Page;
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "fiori-person-ui5-more-"));
    ({ context, page } = await openTestPage());
    await page.route("https://flp.test/**", (r) => r.fulfill({ contentType: "text/html", body: MORE }));
    await page.goto("https://flp.test/sap/bc/ui2/flp?sap-client=100#Order-manage");
    await page.waitForFunction(() => (window as unknown as { ready?: boolean }).ready && document.getElementById("v--grid"), undefined, { timeout: 60_000 });
    await page.waitForTimeout(800);
  }, 90_000);
  afterAll(async () => {
    await context?.close();
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  test("a suggestion picked into a field of tokens, a search by its magnifier, Space on a checkbox, a grid row by its selector", async () => {
    const r = new Recorder({ dir, auto: false, by: "test", pollMs: 5 });
    const d = new FioriDriver({ id: "T1", title: "More", url: page.url(), page } as unknown as ChromeTab, { id: "chrome:T1", surface: "fiori", where: "browser tab 1", client: "100" }, 1, { recordReplay: false, idleTimeoutMs: 5000 });
    await r.watch(d, await d.refresh(), "picks", { busy: () => false });
    await page.click("#v--supplier-inner");
    await page.keyboard.type("Acm");
    await page.locator(".sapMPopover li").filter({ hasText: "Acme Corp" }).first().click();
    await page.waitForTimeout(700);
    await page.click("#v--search-I");
    await page.keyboard.type("4711");
    await page.click("#v--search-search");
    await page.waitForTimeout(700);
    await page.focus("#v--closed");
    await page.keyboard.press(" ");
    await page.waitForTimeout(700);
    await page.locator("#v--grid div[data-sap-ui-rowindex='1']").first().click();
    await page.waitForTimeout(1500);
    const { test: t, text } = await r.stop();
    if (process.env.SAP_TEST_SHOW) console.log(text);
    expect(t.steps.map((x) => x.action)).toEqual([
      { do: "set", id: "supplier", value: "Acme Corp", enter: true },
      { do: "set", id: "search", value: "4711", enter: true },
      { do: "check", id: "closed", value: true },
      { do: "select", id: "grid", row: 1 },
    ]);
    expect(t.steps[3]?.row).toMatchObject({ table: "grid", key: { Order: "4500002" } });
    // Replayed in the page loaded again, writes off: the token, the search, the box and the row, as recorded.
    await page.reload();
    await page.waitForFunction(() => (window as unknown as { ready?: boolean }).ready && document.getElementById("v--grid"), undefined, { timeout: 60_000 });
    await page.waitForTimeout(800);
    const res = await replay(d, policyFromEnv({ SAP_WRITE: "off" }), t, { leaveOnFailure: false });
    if (res.aborted) console.log(res.aborted);
    expect(res.steps.map((x) => x.failures.join(" ") || x.outcome)).toEqual(Array(4).fill("pass"));
    const state = await page.evaluate(() => {
      const core = (window as unknown as { sap: { ui: { getCore(): { byId(id: string): { getTokens?(): { getText(): string }[]; getSelected?(): boolean; getSelectedIndices?(): number[] } } } } }).sap.ui.getCore();
      return { tokens: core.byId("v--supplier").getTokens?.().map((x) => x.getText()), closed: core.byId("v--closed").getSelected?.(), rows: core.byId("v--grid").getSelectedIndices?.() };
    });
    expect(state).toEqual({ tokens: ["Acme Corp"], closed: true, rows: [1] });
  }, 180_000);
});

describe.skipIf(!process.env.SAP_TEST_CHROME || !CDN)("Fiori: a person's recording on real OpenUI5", () => {
  let context: BrowserContext;
  let page: Page;
  let dir: string;
  let skip = 0;
  const load = async () => {
    await page.goto("https://flp.test/sap/bc/ui2/flp?sap-client=100#Order-manage");
    await page.waitForFunction(() => (window as unknown as { ready?: boolean }).ready && document.getElementById("v--go"), undefined, { timeout: 60_000 });
    await page.waitForTimeout(500);
  };
  const driverOf = () => new FioriDriver({ id: "T1", title: "Orders", url: page.url(), page } as unknown as ChromeTab, { id: "chrome:T1", surface: "fiori", where: "browser tab 1", client: "100" }, 1, { recordReplay: false, idleTimeoutMs: 5000 });
  let recorded: SapTest;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "fiori-person-ui5-"));
    ({ context, page } = await openTestPage());
    await page.route("https://flp.test/**", (r) => r.fulfill({ contentType: "text/html", body: UI5(skip) }));
    await load();
  }, 90_000);
  afterAll(async () => {
    await context?.close();
    if (dir) await rm(dir, { recursive: true, force: true });
  });
  const pause = () => page.waitForTimeout(700);

  test("a value help, a dropdown, a checkbox, Go, a row and a Save done by hand: steps a replay finds again", async () => {
    const r = new Recorder({ dir, auto: false, by: "test", pollMs: 5 });
    const d = driverOf();
    await r.watch(d, await d.refresh(), "orders by hand", { busy: () => false });
    await page.click("#v--order-inner");
    await page.keyboard.type("4500001");
    await page.keyboard.press("Tab");
    await pause();
    await page.click("#v--customer-vhi");
    await pause();
    await page.locator(".sapMDialog input").click();
    await page.keyboard.type("C1");
    await pause();
    await page.locator(".sapMDialog button").filter({ hasText: "OK" }).click();
    await pause();
    await page.click("#v--status");
    await pause();
    await page.locator(".sapMPopover li[data-sap-ui]").filter({ hasText: "Closed" }).click();
    await pause();
    await page.locator(".sapMCb").filter({ hasText: "Blocked only" }).click();
    await pause();
    await page.click("#v--go");
    await pause();
    await page.locator("#v--list tbody tr").first().locator("td").nth(2).click();
    await pause();
    await page.click("#v--note-inner");
    await page.keyboard.type("urgent");
    await pause();
    await page.locator("button").filter({ hasText: "Save" }).click();
    await page.waitForTimeout(1500);
    const { test: t, text } = await r.stop();
    recorded = t;
    if (process.env.SAP_TEST_SHOW) console.log(text);
    expect(t.steps.map((s) => s.action?.do)).toEqual(["set", "f4", "set", "press", "combo", "check", "press", "press", "set", "press"]);
    expect(t.steps[1]?.action).toEqual({ do: "f4", id: "customer" });
    expect(t.steps[2]?.target).toMatchObject({ label: "Customer", ui5: "sap.m.Input", popup: "Select Customer" });
    expect(t.steps[3]?.target).toMatchObject({ label: "OK", ui5: "sap.m.Button", popup: "Select Customer" });
    expect(t.steps[4]?.action).toEqual({ do: "combo", id: "status", value: "Closed" });
    expect(t.steps[5]?.target).toMatchObject({ type: "checkbox", label: "Blocked only", ui5: "sap.m.CheckBox" });
    expect(t.steps[7]?.row).toMatchObject({ table: "list", key: { Order: "4500001" } });
    expect(t.steps[9]?.risk).toBe("commit");
  }, 120_000);

  test("replayed in the page loaded again, ids numbered anew: writes off stops PREPARED at the Save; writes on saves once", async () => {
    for (const [write, saved] of [["off", 0], ["on", 1]] as const) {
      skip += 7;
      await load();
      const res = await replay(driverOf(), policyFromEnv({ SAP_WRITE: write }), recorded, { leaveOnFailure: false });
      if (res.aborted) console.log(write, res.aborted);
      expect(res.steps.slice(0, 9).map((s) => s.failures.join(" ") || s.outcome)).toEqual(Array(9).fill("pass"));
      expect(res.steps[9]?.outcome).toBe(write === "off" ? "prepared" : "pass");
      expect(await page.evaluate(() => (window as unknown as { saved: number }).saved)).toBe(saved);
    }
  }, 180_000);
});
