/**
 * The structured screen (view/fiori-screen.ts) on real OpenUI5 controls (SAP-230): an error message box, a filter's
 * tokens, a field in error, a dropdown, a checkbox, a button, and a field whose data has not come (T): bound by a
 * relative path with no object to read it from, then bound to one; a resource model's text is no such field.
 *
 * Development only: it loads OpenUI5 from a CDN, so no CI job runs it; test/record/fiori-replay.test.ts reads the same
 * lines written by hand. Run it when ui5Look or the reader changes:
 *
 *   SAP_TEST_CHROME=/path/to/chrome SAP_TEST_UI5_CDN=https://sdk.openui5.org/1.120.30 bun test ./scripts/dev/fiori-structured-screen-ui5.test.ts
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { BrowserContext, Page } from "playwright-core";
import { locate, parseScreen } from "../../src/view/screen.js";
import { openTestPage } from "../../test/helpers/shared-chrome.js";
import { ui5Look } from "../../src/surfaces/fiori/page/look.js";

const CDN = process.env.SAP_TEST_UI5_CDN ?? "";

const UI5 = `<!doctype html><title>Orders (test)</title>
<script id="sap-ui-bootstrap" src="${CDN}/resources/sap-ui-core.js" data-sap-ui-libs="sap.m" data-sap-ui-async="true" data-sap-ui-compatVersion="edge"></script>
<body class="sapUiBody"><div id="content"></div><script>
sap.ui.getCore().attachInit(() => sap.ui.require(["sap/m/MessageBox", "sap/m/MultiInput", "sap/m/Token", "sap/m/Label", "sap/m/Input", "sap/m/Select", "sap/ui/core/Item", "sap/m/Button", "sap/m/CheckBox", "sap/m/Text", "sap/m/VBox", "sap/ui/model/json/JSONModel", "sap/ui/model/resource/ResourceModel"], (MB, MI, Token, Label, Input, Select, Item, Button, CheckBox, Text, VBox, JSONModel, ResourceModel) => {
  const add = (l, c) => { new Label({ text: l, labelFor: c }).placeAt("content"); c.placeAt("content"); };
  const supplier = new Input("v--supplier", { value: "{Supplier}" });
  const box = new VBox("v--box", { items: [new Label({ text: "Supplier", labelFor: supplier }), supplier, new Text("v--caption", { text: "{i18n>SUPPLIER}" })] });
  box.setModel(new JSONModel({ Order: { Supplier: "S-01" } }));
  box.setModel(new ResourceModel({ bundleUrl: "i18n/i18n.properties", supportedLocales: [""], fallbackLocale: "" }), "i18n");
  box.placeAt("content");
  add("Orphan", new Input("v--orphan", { value: "{Supplier}" }));
  window.bindSupplier = () => supplier.bindElement("/Order");
  add("Order", new MI("v--order", { width: "20rem", tokens: [new Token({ text: "=7000" })] }));
  add("Plant", new Input("v--plant", { value: "1710", valueState: "Error", valueStateText: 'Plant "1710" (US) is not known' }));
  add("Status", new Select("v--status", { items: [new Item({ key: "A", text: "Open" })] }));
  new CheckBox("v--blocked", { text: "Blocked", selected: true, editable: false }).placeAt("content");
  new Button("v--go", { text: "Go" }).placeAt("content");
  window.fail = () => MB.error("Inconsistent data.");
  window.ask = () => MB.confirm("Go on?");
  window.ready = true;
}));
</script></body>`;

describe.skipIf(!process.env.SAP_TEST_CHROME || !CDN)("Fiori: the structured screen on real OpenUI5", () => {
  let context: BrowserContext;
  let page: Page;
  beforeAll(async () => {
    ({ context, page } = await openTestPage());
    await page.route("https://ui5.test/**", (r) => r.fulfill({ contentType: "text/html", body: UI5 }));
    await page.route("https://ui5.test/**/*.properties", (r) => r.fulfill({ contentType: "text/plain", body: "SUPPLIER=Supplier name\n" }));
    await page.goto("https://ui5.test/#Order-manage");
    await page.waitForFunction(() => (window as unknown as { ready?: boolean }).ready && document.getElementById("v--go"), undefined, { timeout: 60_000 });
  }, 90_000);
  afterAll(async () => {
    await context?.close();
  });
  const read = async () => parseScreen(`FIORI  Order-manage\n${await page.evaluate(ui5Look, { compact: false })}`);

  test("fields, a dropdown, a checkbox, a button, the title, a field in error", async () => {
    const s = await read();
    const of = (id: string) => locate(s, id)?.control;
    expect(s.title).toBe("Orders (test)");
    expect(of("order")).toMatchObject({ type: "field", label: "Order", value: "=7000" });
    expect(of("plant")).toMatchObject({ type: "field", label: "Plant", value: "1710" });
    expect(of("status")).toMatchObject({ type: "dropdown", value: "Open" });
    expect(of("blocked")).toMatchObject({ type: "checkbox", label: "Blocked", value: "true" });
    expect(s.controls.filter((c) => c.type === "button" && c.label === "Go")).toHaveLength(1);
    expect(s.errors).toEqual(['Plant: Plant "1710" (US) is not known']);
  }, 30_000);

  test("T: a field with no object to read its data from is not loaded, then is; a resource model's text is read", async () => {
    let s = await read();
    const of = (id: string) => locate(s, id)?.control;
    expect(of("supplier")).toMatchObject({ type: "field", label: "Supplier", value: "", notLoaded: true });
    expect(of("supplier")?.rest).toContain("(not loaded yet: look again)");
    // No model at all for the app's own (default) model: its data has not come either.
    expect(of("orphan")?.notLoaded).toBe(true);
    expect(of("caption")).toMatchObject({ value: "Supplier name" });
    expect(of("caption")?.notLoaded).toBeUndefined();
    expect(s.controls.filter((c) => c.notLoaded).map((c) => c.id)).toEqual(["v--supplier", "v--orphan"]);
    await page.evaluate(() => (window as unknown as { bindSupplier: () => void }).bindSupplier());
    await page.waitForTimeout(300);
    s = await read();
    expect(of("supplier")).toMatchObject({ value: "S-01" });
    expect(of("supplier")?.notLoaded).toBeUndefined();
  }, 30_000);

  /** Until `n` dialogs are open, their animation over. */
  const opened = async (n: number) => {
    await page.waitForFunction((x) => (window as unknown as { sap: { ui: { require: (m: string) => { getOpenDialogs(): unknown[] } } } }).sap.ui.require("sap/m/InstanceManager").getOpenDialogs().length === x, n, { timeout: 5000 });
    await page.waitForTimeout(500);
  };
  test("an error message box is an error; a question is a popup and no error", async () => {
    for (const [f, title, errors] of [["ask", "Confirmation", 1], ["fail", "Error", 2]] as const) {
      await page.evaluate((x) => (window as unknown as Record<string, () => void>)[x]?.(), f);
      await opened(1);
      const s = await read();
      expect([s.title, s.windows.length, s.errors?.length]).toEqual([title, 2, errors]);
      if (f === "fail") expect(s.errors?.[0]).toBe("Error: Inconsistent data.");
      await page.keyboard.press("Escape");
      await opened(0);
    }
  }, 30_000);
});
