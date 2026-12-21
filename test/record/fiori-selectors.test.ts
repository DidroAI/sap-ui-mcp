/**
 * SAP-51: Fiori controls whose ids UI5 generates (`__input4`, `__clone1198`, `__dialog2-ok`) and numbers anew on each
 * page load. A replayed step acts on the one control of the recorded type and label in the app on screen, else it
 * fails and says why, sending nothing; a row goes by its cells (SAP-47). What broke live on 2026-12-21 (SAP-50) is
 * named B2, B3... in the test names. The views are written as fiori/ui5.ts writes the full view; synthetic, no SAP data.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { normalizeAction } from "../../src/core/action.js";
import { policyFromEnv } from "../../src/core/guard.js";
import { resetMasker, useMasker } from "../../src/core/mask.js";
import { type Action, ActionError, type Assessment, type Driver, type LookOptions, type SessionInfo, type Surface } from "../../src/core/types.js";
import { assessAction } from "../../src/fiori/risk.js";
import { generatedId } from "../../src/record/fiori-screen.js";
import { parseTest, type SapTest } from "../../src/record/format.js";
import { hints, Recorder } from "../../src/record/recorder.js";
import { replay } from "../../src/record/replay.js";
import { locate, parseScreen } from "../../src/record/screen.js";

const APP = "Material-displayStockOverview";
const C = `application-${APP}-component---S1--`;
const TABLE = `${C}list`;

/**
 * A freestyle app: a Material field with a value help (a dialog with two inputs and OK, ids UI5 generates), a list of
 * materials whose rows have generated ids, and a Post button with a generated id. `base` is where UI5's numbers start
 * on this load. Judged by the real Fiori rules (risk.ts).
 */
class StockFiori implements Surface {
  readonly name = "fiori" as const;
  info: SessionInfo = { id: "fake:stock", surface: "fiori", system: "ZTS", client: "100", where: "fake tab", transaction: APP, title: "Stock" };
  base = 100;
  dialog = false;
  /** The labels of the value help's two inputs, in the order UI5 numbers them. */
  fields = ["Material", "Batch"];
  typed: Record<string, string> = {};
  material = "";
  rows = [
    { m: "TG11", p: "1710" },
    { m: "TG12", p: "1710" },
  ];
  opened: string | undefined;
  posted = 0;
  acts: Action[] = [];
  judged: string[] = [];

  private n = (k: number) => this.base + k;
  private rowId = (i: number) => `${TABLE}-__clone${this.n(10 + i)}`;

  view(): string {
    return [
      `FIORI  ${APP}  system ZTS/100  user TESTER`,
      `PAGE Stock - Single Material (#${APP})`,
      `sap.m.Input id=${C}MaterialInput "Material": value="${this.material}" (f4)`,
      `sap.m.Button id=__button${this.n(7)} text="Post"`,
      `sap.m.Table id=${TABLE} "Materials": columns: Material | Plant (${this.rows.length} rows)`,
      ...this.rows.map((r, i) => `  sap.m.ColumnListItem id=${this.rowId(i)} row: ${r.m} | ${r.p}`),
      ...(this.opened ? [`sap.m.Text id=${C}opened text="Opened ${this.opened}"`] : []),
      ...(this.dialog
        ? [
            `POPUP sap.m.Dialog id=__dialog${this.n(2)} "Select Material": title="Select Material"`,
            ...this.fields.map((f, i) => `  sap.m.Input id=__input${this.n(4 + 2 * i)} "${f}": value="${i === this.fields.indexOf(f) ? (this.typed[f] ?? "") : ""}"`),
            `  sap.m.Button id=__dialog${this.n(2)}-ok text="OK"`,
          ]
        : []),
    ].join("\n");
  }

  look(o: LookOptions): string {
    if (!o.id) return this.view();
    if (o.id !== TABLE && o.id !== "list") throw new ActionError(`No control ${o.id} on this screen.`);
    const from = o.rows?.from ?? 0;
    const to = Math.min(o.rows?.to ?? -1, this.rows.length - 1);
    const rows = o.rows ? this.rows.slice(from, to + 1).map((r, i) => `  row ${from + i} #__clone${this.n(10 + from + i)}: ${r.m} | ${r.p}`) : [];
    return [`Table #list columns: Material | Plant (${this.rows.length} rows, ${this.rows.length} loaded${rows.length ? `; rows ${from}-${from + rows.length - 1} here` : ""})`, ...rows].join("\n");
  }

  private control(id: string) {
    const c = locate(parseScreen(this.view()), id)?.control;
    if (!c) throw new ActionError(`No control ${id} on this screen.`);
    return c;
  }

  private run(a: Action): string {
    this.acts.push(a);
    if (a.do === "open") {
      Object.assign(this, { dialog: false, typed: {}, material: "", opened: undefined });
      return `open ${a.app}`;
    }
    if (a.do === "key" && a.key === "Escape") {
      this.dialog = false;
      return "key Escape";
    }
    const id = String(a.id ?? "");
    if (typeof a.row === "number" && (id === "list" || id === TABLE)) {
      const r = this.rows[a.row];
      if (!r) throw new ActionError(`list has ${this.rows.length} rows; row ${a.row} is not among them`);
      this.opened = r.m;
      return `press row ${a.row}`;
    }
    const c = this.control(id);
    if (a.do === "f4") this.dialog = true;
    else if (a.do === "set") {
      if (c.window === "main") this.material = String(a.value);
      else this.typed[c.label] = String(a.value);
    } else if (c.type === "row") this.opened = c.rest.replace(/^row: /, "").split(" | ")[0];
    else if (c.label === "OK") {
      this.material = this.typed.Material ?? "";
      this.dialog = false;
    } else if (c.label === "Post") this.posted++;
    else throw new ActionError(`cannot ${a.do} ${id}`);
    return `${a.do} ${c.id}`;
  }

  driver(): Driver {
    const self = this;
    return {
      get info() {
        return self.info;
      },
      refresh: async () => self.info,
      valid: async () => true,
      look: async (o: LookOptions) => self.look(o),
      assess: async (a: Action): Promise<Assessment> => {
        self.judged.push(String(a.id ?? a.do));
        if (a.do === "open" || a.do === "key") return assessAction(a, undefined);
        if (typeof a.row === "number") return { risk: "navigate", reason: "a row of the list" };
        const c = locate(parseScreen(self.view()), String(a.id))?.control;
        const judged = assessAction(a, c && { type: c.ui5 ?? "", id: c.id, text: c.label }, { language: "EN" });
        return c && c.id !== a.id ? { ...judged, resolved: c.id, named: true } : judged;
      },
      act: async (a: Action) => self.run(a),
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

const off = policyFromEnv({ SAP_WRITE: "off" });
const on = policyFromEnv({ SAP_WRITE: "on" });
const OPEN = { do: "open", app: `#${APP}` };

const dirs: string[] = [];
afterEach(async () => {
  resetMasker();
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

/** Records `actions` as the server does while a recording is on: the whole id is acted on, the handle written is kept. */
async function record(sap: StockFiori, actions: Record<string, unknown>[]): Promise<{ t: SapTest; file: string }> {
  const dir = await mkdtemp(join(tmpdir(), "fiori-selectors-"));
  dirs.push(dir);
  const r = new Recorder({ dir, auto: false, by: "test", pollMs: 1 });
  const d = sap.driver();
  await r.start(d, await d.refresh(), "stock");
  for (const raw of actions) {
    const a = normalizeAction(raw);
    const j = await d.assess(a);
    const acting = j.resolved ? { ...a, id: j.resolved } : a;
    await r.act(d, acting, j.risk, () => d.act(acting), a.id);
  }
  const { path } = await r.stop();
  const file = await readFile(path, "utf8");
  Object.assign(sap, { acts: [], judged: [], posted: 0 });
  return { t: parseTest(file), file };
}

describe("ids UI5 generates (B2)", () => {
  test("the ids SAP-50 saw are told apart from ids an app or Fiori elements set", () => {
    for (const id of ["__clone1198", "__input4", "__item265-button", "__dialog2-ok", "idToggleButton-__clone1586", "ITF-__dialog2-ITB--header-0", "__item39-__clone19", `${TABLE}-__clone12`])
      expect([id, generatedId(id)]).toEqual([id, true]);
    for (const id of ["btnGo", "SoldToParty-inner", "MaterialInput", "ItemsFacet::gridTable-rows-row0", "Supplier::Field", "filterItemControl_BASIC-PurchaseOrder", "__mbox-btn-1x", "Items", "my__input4"])
      expect([id, generatedId(id)]).toEqual([id, false]);
  });
});

describe("a step finds its control by type and label (B3)", () => {
  const VALUE_HELP = [OPEN, { do: "f4", id: "MaterialInput" }, { do: "set", id: "__input104", value: "TG11" }, { do: "press", id: "__dialog102-ok" }];

  test("the recording keeps the control's UI5 class and label next to the generated id", async () => {
    const { t } = await record(new StockFiori(), VALUE_HELP);
    expect(t.steps[2]?.target).toEqual({ id: "__input104", type: "field", label: "Material", ui5: "sap.m.Input" });
    expect(t.steps[3]?.target).toMatchObject({ id: "__dialog102-ok", type: "button", label: "OK", ui5: "sap.m.Button" });
  });

  test("the id that names Batch now is not typed into: the value goes to Material, by its new id", async () => {
    const sap = new StockFiori();
    const { t } = await record(sap, VALUE_HELP);
    // Same numbers, other order: "__input104" is Batch on this load (live, 2026-12-21: TG11 went into Batch, step "ok").
    sap.fields = ["Batch", "Material"];
    const r = await replay(sap.driver(), off, t, { pollMs: 1 });
    expect([r.passed, r.steps.flatMap((s) => s.failures)]).toEqual([true, []]);
    expect([sap.typed.Material, sap.typed.Batch, sap.material]).toEqual(["TG11", undefined, "TG11"]);
    expect(sap.acts.find((a) => a.do === "set")?.id).toBe("__input106");
  });

  test("another load, other numbers: found by type and label, and the guard judged that control", async () => {
    const sap = new StockFiori();
    const { t } = await record(sap, VALUE_HELP);
    sap.base = 300;
    const r = await replay(sap.driver(), off, t, { pollMs: 1 });
    expect([r.passed, sap.material]).toEqual([true, "TG11"]);
    expect(sap.acts.filter((a) => a.do !== "open").map((a) => a.id)).toEqual([`${C}MaterialInput`, "__input304", "__dialog302-ok"]);
    expect(sap.judged).toContain("__input304");
    expect(sap.judged).not.toContain("__input104");
  });

  test("no control, or several, of that type and label: the step fails, says why, and sends nothing", async () => {
    const sap = new StockFiori();
    const { t } = await record(sap, VALUE_HELP);
    sap.fields = ["Plant", "Batch"];
    const none = await replay(sap.driver(), off, t, { pollMs: 1 });
    expect(none.passed).toBe(false);
    expect(none.steps[2]?.failures[0]).toContain('no field "Material" in the popup now');
    expect(none.steps[2]?.failures[0]).toContain("nothing was sent");
    expect(sap.acts.some((a) => a.do === "set")).toBe(false);
    sap.fields = ["Material", "Material"];
    sap.acts = [];
    const two = await replay(sap.driver(), off, t, { pollMs: 1 });
    expect(two.steps[2]?.failures[0]).toContain('2 controls are field "Material" in the popup');
    expect(sap.acts.some((a) => a.do === "set")).toBe(false);
  });

  test("a step done in a popup is not taken to the page when the popup is not open", async () => {
    const sap = new StockFiori();
    const { t } = await record(sap, VALUE_HELP);
    // Without the f4 no value help opens: the page's own Material field is not typed into instead.
    const lost = { ...t, steps: t.steps.filter((_, i) => i !== 1) };
    const r = await replay(sap.driver(), off, lost, { pollMs: 1 });
    expect(r.steps[1]?.failures[0]).toContain("the step was done in a popup, and none is open now");
    expect(sap.acts.some((a) => a.do === "set")).toBe(false);
  });

  test("an id the app set that names another control now fails too, never ok on another field", async () => {
    const sap = new StockFiori();
    const { t } = await record(sap, VALUE_HELP);
    const other = structuredClone(t);
    other.steps[1]!.target!.label = "Plant";
    const r = await replay(sap.driver(), off, other, { pollMs: 1 });
    expect(r.steps[1]?.failures[0]).toContain('MaterialInput is field "Material" now, the recording field "Plant": nothing was sent');
    expect(sap.acts.some((a) => a.do === "f4")).toBe(false);
  });

  test("a recording of 0.8.4, without the control's class, is matched by type and label", async () => {
    const sap = new StockFiori();
    const { t } = await record(sap, VALUE_HELP);
    delete t.steps[2]!.target!.ui5;
    sap.fields = ["Batch", "Material"];
    expect((await replay(sap.driver(), off, t, { pollMs: 1 })).passed).toBe(true);
    expect(sap.typed.Material).toBe("TG11");
  });
});

describe("only the app on screen (B4)", () => {
  test("a control of an app the launchpad keeps behind is not acted on", async () => {
    const sap = new StockFiori();
    const t = { ...(await record(sap, [OPEN])).t };
    t.steps.push({ action: { do: "press", id: "application-PurchaseOrder-manage-component---list--btnGo" }, risk: "read" });
    const r = await replay(sap.driver(), off, t, { pollMs: 1 });
    expect(r.steps[1]?.failures[0]).toContain(`is in the app PurchaseOrder-manage, and the app on screen is ${APP}: nothing was sent`);
    expect(sap.acts.filter((a) => a.do === "press")).toEqual([]);
  });
});

describe("rows by their cells (B11)", () => {
  test("a row pressed by its generated id is recorded as the list's row named by its cells", async () => {
    const { t } = await record(new StockFiori(), [OPEN, { do: "press", id: "__clone111" }]);
    expect(t.steps[1]).toMatchObject({ action: { do: "press", id: "list", row: 1 }, row: { table: "list", key: { Material: "TG12", Plant: "1710" } }, target: { id: TABLE, type: "table" } });
  });

  test("replayed after the list changed order and UI5 numbered its rows anew: the same material opens", async () => {
    const sap = new StockFiori();
    const { t } = await record(sap, [OPEN, { do: "press", id: "__clone111" }]);
    sap.rows.reverse();
    sap.base = 500;
    const r = await replay(sap.driver(), off, t, { pollMs: 1 });
    expect([r.passed, sap.opened]).toEqual([true, "TG12"]);
    expect(sap.acts.at(-1)).toMatchObject({ do: "press", row: 0 });
  });

  test("two rows with those cells: refused, nothing pressed", async () => {
    const sap = new StockFiori();
    const { t } = await record(sap, [OPEN, { do: "press", id: "__clone111" }]);
    sap.rows.push({ m: "TG12", p: "1710" });
    const r = await replay(sap.driver(), off, t, { pollMs: 1 });
    expect(r.steps[1]?.failures.join(" ")).toContain("all have Material=TG12, Plant=1710");
    expect(sap.opened).toBeUndefined();
  });

  test("SAP_MASK_FIELDS: a listed column's cell is not written as the row's key", async () => {
    useMasker({ SAP_MASK_FIELDS: "Material" });
    const { file } = await record(new StockFiori(), [OPEN, { do: "press", id: "__clone111" }]);
    expect(file).not.toContain("TG12");
  });
});

describe("the guard judges the control found (two-way)", () => {
  const POST = [OPEN, { do: "press", id: "__button107" }];

  test("writes off: a Post found by its label on another load is refused, nothing is sent", async () => {
    const sap = new StockFiori();
    const { t } = await record(sap, POST);
    expect(t.steps[1]).toMatchObject({ risk: "commit", target: { label: "Post", ui5: "sap.m.Button" } });
    sap.base = 300;
    const r = await replay(sap.driver(), off, t, { pollMs: 1 });
    expect(r.passed).toBe(false);
    expect(["refused", "prepared"]).toContain(r.steps[1]?.outcome ?? "");
    expect([sap.posted, sap.acts.some((a) => a.do === "press")]).toEqual([0, false]);
    expect(sap.judged).toContain("__button307");
  });

  test("writes on: the Post found is pressed once, by its new id", async () => {
    const sap = new StockFiori();
    const { t } = await record(sap, POST);
    sap.base = 300;
    const r = await replay(sap.driver(), on, t, { pollMs: 1 });
    expect([r.passed, sap.posted]).toEqual([true, 1]);
    expect(sap.acts.filter((a) => a.do === "press").map((a) => a.id)).toEqual(["__button307"]);
  });
});

describe("the recorder's hints", () => {
  test("a step on a generated id with no label to find it by is named at stop", () => {
    const t = { format: "sap-gui-test/1", name: "t", recorded: { at: "x", surface: "fiori" }, start: {}, variables: {}, steps: [{ action: OPEN }, { action: { do: "press", id: "__button7" }, target: { id: "__button7", type: "button" } }, { action: { do: "press", id: "__button8" }, target: { id: "__button8", type: "button", label: "OK" } }] } as SapTest;
    expect(hints(t).join(" ")).toContain("Step 2 acts on an id UI5 numbers anew on each load, on a control without a label");
  });
});
