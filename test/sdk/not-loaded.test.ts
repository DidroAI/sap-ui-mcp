/**
 * SAP-230 defect T (live 2026-12-22): after `sap.open` of an app the launchpad kept, the object page reopened at its
 * Items section, and a field of the section above, under the page's sticky title, read `found: true, value: ""` with
 * its binding not resolved (`{value:Supplier}`, no context). `expect(sap.field("Supplier::Field")).toBeEmpty()` passed
 * while the field held a supplier. A reader never gives a value whose data has not come: it waits (bounded), then
 * fails and says what to do. The same for a table's rows, a button's label and a popup's text, and for the checks of
 * a recording. Synthetic views and UI5 stand-ins (fiori-fixtures), no SAP data.
 */
import { afterEach, describe, expect as bunExpect, test } from "bun:test";
import { type Action, type Assessment, type Driver, type LookOptions, type SessionInfo, type Surface } from "../../src/core/types.js";
import { captureValue, evaluate } from "../../src/record/checks.js";
import { parseScreen } from "../../src/view/screen.js";
import { connect, expect, findButton, parseGrid } from "../../src/sdk/index.js";
import { FakeControl, installPage, removePage } from "../helpers/fiori-fixtures.js";
import { ui5Look } from "../../src/surfaces/fiori/page/look.js";

const OBJ = "test.orders::OrderObjectPage--fe";
const FIELD = `${OBJ}::Supplier::Field`;
const TABLE = `${OBJ}::Items::responsiveTable`;
const NOT_LOADED = "(not loaded yet: select its section)";

/** The object page, its Items section selected; the Supplier field above it loaded or not. */
function objectPage(supplier: "loaded" | "not loaded" | "empty", extra: string[] = []): string {
  const field =
    supplier === "loaded"
      ? [`  sap.ui.comp.smartfield.SmartField id=${FIELD} "Supplier": value="S-01" {value:Supplier ctx:/Order('7000')}`, `    sap.m.Text id=${FIELD}-text "Supplier": text="Test Supplier 1 (S-01)" {text:Supplier ctx:/Order('7000')}`]
      : supplier === "empty"
        ? [`  sap.ui.comp.smartfield.SmartField id=${FIELD} "Supplier": {value:Supplier ctx:/Order('7000')}`]
        : [`  sap.ui.comp.smartfield.SmartField id=${FIELD} "Supplier": ${NOT_LOADED} {value:Supplier}`];
  return [
    "FIORI  Order-manage  system ZTS/100  user TESTER",
    "PAGE Test Order 7000 (#Order-manage&/Order('7000'))",
    `sap.uxap.ObjectPageSection id=${OBJ}::FacetSection::General title="General Information"`,
    ...field,
    `sap.uxap.ObjectPageSection id=${OBJ}::FacetSection::Items title="Items" (selected)`,
    `  sap.m.Table id=${TABLE} "Items": columns: Item | Material (2 rows)`,
    ...extra,
  ].join("\n");
}

/** One Fiori tab whose full view is `view()` and whose reads of one control are `control(options)`; counts the reads. */
class Page implements Surface {
  readonly name = "fiori" as const;
  info: SessionInfo = { id: "fake:fiori", surface: "fiori", system: "ZTS", client: "100", where: "fake tab", transaction: "Order-manage", title: "Test Order" };
  looks = 0;
  constructor(
    public view: () => string,
    public control: (o: LookOptions) => string = () => {
      throw new Error("No control");
    },
  ) {}
  driver(): Driver {
    return {
      info: this.info,
      refresh: async () => this.info,
      valid: async () => true,
      look: async (o: LookOptions) => {
        this.looks++;
        return o.id ? this.control(o) : this.view();
      },
      assess: async (_a: Action): Promise<Assessment> => ({ risk: "read", reason: "test" }) as Assessment,
      act: async (a: Action) => `${a.do}`,
      screenshot: async () => Buffer.from(""),
      close: async () => {},
    };
  }
  async discover() {
    return [{ ...this.info }];
  }
  async open() {
    return this.driver();
  }
  async doctor() {
    return [];
  }
}

const quick = { timeout: 300 };

describe("T: the view says a field's value has not loaded (surfaces/fiori/page/look.ts)", () => {
  afterEach(removePage);
  const odata = { isA: (t: string) => t === "sap.ui.model.odata.v2.ODataModel", getMetadata: () => ({ getName: () => "sap.ui.model.odata.v2.ODataModel" }) };
  const i18n = { isA: (t: string) => t === "sap.ui.model.resource.ResourceModel", getMetadata: () => ({ getName: () => "sap.ui.model.resource.ResourceModel" }) };
  const subSection = () => new FakeControl({ type: "sap.uxap.ObjectPageSubSection", id: `${OBJ}::General::SubSection`, props: { title: "General Information" } });
  /** A smart field bound to Supplier: in an object page section, with or without its object, with this model. */
  const smartField = (o: { context: boolean; model?: unknown; path?: string; modelName?: string; value?: string; parent?: FakeControl }) =>
    new FakeControl({
      type: "sap.ui.comp.smartfield.SmartField",
      id: FIELD,
      props: { value: o.value ?? "" },
      ...(o.parent ? { parent: o.parent } : {}),
      methods: {
        getBindingInfo: (p: string) => (p === "value" ? { parts: [{ path: o.path ?? "Supplier", ...(o.modelName ? { model: o.modelName } : {}) }] } : undefined),
        getBindingContext: () => (o.context ? { getPath: () => "/Order('7000')" } : undefined),
        getModel: () => o.model,
      } as never,
    });
  const label = () => new FakeControl({ type: "sap.m.Label", id: `${FIELD}-label`, isA: ["sap.m.Label"], props: { text: "Supplier" }, methods: { getLabelFor: () => FIELD } as never });
  /** The smart field's line: by its id in the full view, by its handle in the compact one. */
  const line = (view: string) => view.split("\n").find((l) => /SmartField (?:id=|#)/.test(l)) ?? "";

  test("bound by a relative path to OData with no object to read it from: not loaded, no value, in both views", () => {
    installPage([label(), smartField({ context: false, model: odata, parent: subSection() })]);
    for (const compact of [false, true]) {
      const l = line(ui5Look({ compact }));
      bunExpect(l).toContain(NOT_LOADED);
      bunExpect(l).not.toContain("value=");
    }
  });

  test("no model yet (a lazy section not connected): not loaded; outside an object page section: look again", () => {
    installPage([smartField({ context: false })]);
    bunExpect(line(ui5Look({ compact: false }))).toContain("(not loaded yet: look again)");
  });

  test("a value without its data is not shown", () => {
    installPage([smartField({ context: false, model: odata, value: "OLD-1", parent: subSection() })]);
    bunExpect(line(ui5Look({ compact: false }))).not.toContain("OLD-1");
  });

  test("two ways: with its object, a resource model's text, an absolute path: no mark", () => {
    for (const f of [
      smartField({ context: true, model: odata, value: "S-01", parent: subSection() }),
      smartField({ context: false, model: i18n, modelName: "i18n", path: "SUPPLIER", value: "Supplier", parent: subSection() }),
      smartField({ context: false, model: odata, path: "/Defaults/Supplier", value: "S-01", parent: subSection() }),
    ]) {
      installPage([f]);
      const l = line(ui5Look({ compact: false }));
      bunExpect(l).not.toContain("not loaded");
      bunExpect(l).toContain("value=");
      removePage();
    }
  });
});

describe("T: the screen parsed keeps it (view/fiori-screen.ts)", () => {
  test("the field and its wrapper are not loaded; a loaded one is", () => {
    const c = parseScreen(objectPage("not loaded")).controls.find((x) => x.id === FIELD);
    bunExpect(c?.notLoaded).toBe(true);
    bunExpect(parseScreen(objectPage("loaded")).controls.find((x) => x.id === FIELD)?.notLoaded).toBeUndefined();
    // A wrapper takes it from what it shows.
    const inner = objectPage("loaded").replace(`text="Test Supplier 1 (S-01)" {text:Supplier ctx:/Order('7000')}`, `${NOT_LOADED} {text:Supplier}`);
    bunExpect(parseScreen(inner).controls.find((x) => x.id === FIELD)?.notLoaded).toBe(true);
  });
});

describe("T: SDK field readers", () => {
  test("the live case: toBeEmpty() does not pass, nor .not, and says why", async () => {
    await using sap = await connect({ surfaces: [new Page(() => objectPage("not loaded"))], write: "off", ...quick });
    await bunExpect(expect(sap.field("Supplier::Field")).toBeEmpty()).rejects.toThrow("its value has not loaded yet: select its section");
    const s = await sap.field("Supplier::Field").state();
    bunExpect(s).toMatchObject({ found: true, loaded: false });
    bunExpect(s.value).toBeUndefined();
    await bunExpect(expect(sap.field("Supplier::Field")).not.toBeEmpty()).rejects.toThrow("not loaded");
    await bunExpect(expect(sap.field("Supplier::Field")).toHaveValue("")).rejects.toThrow("not loaded");
    await bunExpect(expect(sap.field("Supplier::Field")).not.toHaveValue("Test Supplier 1 (S-01)")).rejects.toThrow("not loaded");
    await bunExpect(expect(sap.field("Supplier::Field")).toBeReadOnly()).rejects.toThrow("not loaded");
    // It is there: visible passes.
    await expect(sap.field("Supplier::Field")).toBeVisible();
    await bunExpect(sap.field("Supplier::Field").value()).rejects.toThrow(/is on the screen, but its value has not loaded yet \(waited 300 ms\): select its section/);
    await bunExpect(sap.field("Supplier::Field").editable()).rejects.toThrow("not loaded");
  });

  test("a value that loads while it waits is read; a loaded empty field is empty (two ways)", async () => {
    const page = new Page(() => (page.looks < 3 ? objectPage("not loaded") : objectPage("loaded")));
    await using sap = await connect({ surfaces: [page], write: "off", timeout: 3000 });
    bunExpect(await sap.field("Supplier::Field").value()).toBe("Test Supplier 1 (S-01)");
    await expect(sap.field("Supplier::Field")).toHaveValue("Test Supplier 1 (S-01)");
    page.view = () => objectPage("empty");
    await expect(sap.field("Supplier::Field")).toBeEmpty();
    bunExpect(await sap.field("Supplier::Field").value()).toBe("");
  });
});

describe("T: SDK grid, row and cell readers", () => {
  const LOADING = "(loading: its rows are not read yet; look again)";
  /** sap.look with the table's id: compact, the head and its rows; a range read adds its notes. */
  const table = (state: "loading" | "loaded") => (o: LookOptions) => {
    if (state === "loaded")
      return [`Table #${TABLE} "Items": columns: Item | Material (2 rows${o.rows ? ", 2 loaded; rows 0-1 here" : ""})`, `  row 0 #${TABLE}-row-0: 10 | M-01`, `  row 1 #${TABLE}-row-1: 20 | M-02`].join("\n");
    return o.rows
      ? ["NOTE the table is still loading: its rows are not read yet; read it again.", `Table #${TABLE} "Items": columns: Item | Material (0 rows, 0 loaded)`].join("\n")
      : `Table #${TABLE} "Items": columns: Item | Material ${LOADING}`;
  };

  test("parseGrid: a table whose rows have not come is not loaded, and its count is not taken", () => {
    const g = parseGrid(table("loading")({ compact: true, id: TABLE, rows: { from: 0, to: 9 } }), TABLE);
    bunExpect([g.loaded, g.total, g.titles]).toEqual([false, undefined, ["Item", "Material"]]);
    bunExpect(parseGrid(table("loading")({ compact: true, id: TABLE }), TABLE)).toMatchObject({ loaded: false, titles: ["Item", "Material"] });
    bunExpect(parseGrid(table("loaded")({ compact: true, id: TABLE }), TABLE).loaded).toBeUndefined();
    // In a section the page has not loaded: its head, or a read of its rows.
    const unloaded = [`Table #${TABLE} "Items": columns: Item | Material (rows not loaded yet: select its section)`, ["NOTE the table's rows are not loaded yet: select its section, then read it again.", `Table #${TABLE} "Items": columns: Item | Material (0 loaded)`].join("\n")];
    for (const text of unloaded) bunExpect(parseGrid(text, TABLE)).toMatchObject({ loaded: false, titles: ["Item", "Material"], rows: [] });
  });

  test("still loading: no row count, no 'no row', no cell; .not.toContainText does not pass", async () => {
    await using sap = await connect({ surfaces: [new Page(() => objectPage("loaded"), table("loading"))], write: "off", ...quick });
    const grid = sap.grid(TABLE);
    await bunExpect(expect(grid).not.toContainText("M-01")).rejects.toThrow("its rows have not loaded yet");
    await bunExpect(expect(grid).toHaveRowCount(0)).rejects.toThrow("not loaded");
    await bunExpect(expect(grid).not.toHaveRowCount(2)).rejects.toThrow("not loaded");
    await bunExpect(grid.row({ Item: "10" }).count()).rejects.toThrow("has not loaded its rows yet");
    await bunExpect(grid.row({ Item: "10" }).index()).rejects.toThrow("has not loaded its rows yet");
    await bunExpect(grid.cell(0, "Item")).rejects.toThrow("its rows have not loaded yet");
    await bunExpect(grid.rowCount()).rejects.toThrow("its rows have not loaded yet");
  });

  test("two ways: loaded rows are read", async () => {
    await using sap = await connect({ surfaces: [new Page(() => objectPage("loaded"), table("loaded"))], write: "off", ...quick });
    const grid = sap.grid(TABLE);
    await expect(grid).not.toContainText("M-09");
    await expect(grid).toHaveRowCount(2);
    bunExpect(await grid.row({ Item: "20" }).count()).toBe(1);
    bunExpect(await grid.cell(1, "Material")).toBe("M-02");
    bunExpect(await grid.rowCount()).toBe(2);
  });
});

describe("T: SDK button and popup readers", () => {
  const BTN = `${OBJ}::Supplier::Display`;
  const button = (label?: string) => (label ? `sap.m.Button id=${BTN} text="${label}" {text:SupplierName ctx:/Order('7000')}` : `sap.m.Button id=${BTN} ${NOT_LOADED} {text:SupplierName}`);

  test("findButton: no label matches while a button's label has not loaded: it cannot tell", () => {
    bunExpect(findButton(parseScreen(objectPage("loaded", [button()])), "Test Supplier 1").unloaded?.map((c) => c.id)).toEqual([BTN]);
    // A label that matches is found, whatever other buttons hold.
    bunExpect(findButton(parseScreen(objectPage("loaded", [button(), `sap.m.Button id=${OBJ}::Edit text="Edit"`])), "Edit").control?.id).toBe(`${OBJ}::Edit`);
  });

  test("exists() waits for it, then says it cannot tell; once loaded, it is found", async () => {
    const page = new Page(() => objectPage("loaded", [button()]));
    await using sap = await connect({ surfaces: [page], write: "off", ...quick });
    await bunExpect(sap.button("Test Supplier 1").exists()).rejects.toThrow("has not loaded its label yet");
    page.view = () => objectPage("loaded", [button("Test Supplier 1")]);
    bunExpect(await sap.button("Test Supplier 1").exists()).toBe(true);
    bunExpect(await sap.button("Other").exists()).toBe(false);
  });

  test("popup(): its text not loaded is waited for, then an error; loaded, it is read", async () => {
    const dialog = (text?: string) => [
      `POPUP sap.m.Dialog id=__dialog1 "Supplier": title="Supplier"`,
      text ? `  sap.m.Text id=__dialog1-text text="${text}" {text:SupplierName ctx:/Supplier('S-01')}` : `  sap.m.Text id=__dialog1-text ${NOT_LOADED.replace("select its section", "look again")} {text:SupplierName}`,
      '  sap.m.Button id=__dialog1-close text="Close"',
    ];
    const page = new Page(() => objectPage("loaded", dialog()));
    await using sap = await connect({ surfaces: [page], write: "off", ...quick });
    await bunExpect(sap.popup()).rejects.toThrow('the popup "Supplier" is open, but its content has not loaded yet');
    page.view = () => objectPage("loaded", dialog("Test Supplier 1"));
    bunExpect(await sap.popup()).toEqual({ title: "Supplier", text: "Test Supplier 1" });
  });
});

describe("T: checks of a recording on a field not loaded (record/checks.ts)", () => {
  const not = parseScreen(objectPage("not loaded"));
  const loaded = parseScreen(objectPage("loaded"));
  const empty = parseScreen(objectPage("empty"));
  const check = (value: string) => ({ check: "field" as const, id: "Supplier::Field", label: "Supplier", op: "equals" as const, value });

  test("a field check fails and says why, whatever it expects; visible holds", () => {
    for (const v of ["", "Test Supplier 1 (S-01)"]) {
      const r = evaluate(not, check(v), {});
      bunExpect(r.ok).toBe(false);
      bunExpect(r.text).toContain("its value has not loaded yet");
      bunExpect(r.missed?.actual).toContain("not loaded");
    }
    bunExpect(evaluate(not, { check: "visible", id: "Supplier::Field", op: "equals", value: "true" }, {}).ok).toBe(true);
  });

  test("two ways: loaded, the same checks hold as before", () => {
    bunExpect(evaluate(loaded, check("Test Supplier 1 (S-01)"), {}).ok).toBe(true);
    bunExpect(evaluate(empty, check(""), {}).ok).toBe(true);
    bunExpect(evaluate(loaded, check(""), {}).ok).toBe(false);
  });

  test("a capture from it is no value", () => {
    const r = captureValue(not, { var: "supplier", from: "field", id: "Supplier::Field" });
    bunExpect("error" in r && r.error).toContain("has not loaded yet");
  });
});
