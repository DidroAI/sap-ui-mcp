/**
 * SAP-51: Fiori controls whose ids UI5 generates (`__input4`, `__clone1198`, `__dialog2-ok`) and numbers anew on each
 * page load. A replayed step acts on the one control of the recorded type and label in the app on screen, else it
 * fails and says why, sending nothing; a row goes by its cells (SAP-47). What broke live on 2026-12-21 (SAP-50) is
 * named B2, B3... in the test names. The views are written as surfaces/fiori/page/look.ts writes the full view; synthetic, no SAP data.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { normalizeAction } from "../../src/guard/action.js";
import { policyFromEnv } from "../../src/guard/guard.js";
import { resetMasker, useMasker } from "../../src/mask/mask.js";
import { type Action, ActionError, type Assessment, type Driver, type LookOptions, type SessionInfo, type Surface } from "../../src/core/types.js";
import { assessAction } from "../../src/surfaces/fiori/risk.js";
import { fioriControl, generatedId } from "../../src/view/fiori-screen.js";
import { parseTest, type SapTest } from "../../src/view/format.js";
import { type AssertInput, type CaptureInput, hints, Recorder } from "../../src/record/recorder.js";
import { replay } from "../../src/record/replay.js";
import { locate, parseScreen } from "../../src/view/screen.js";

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
  /** The value help's checkboxes (ids UI5 generates, numbered after its inputs): label and state, in that order. */
  boxes: { label: string; on: boolean }[] = [{ label: "Supplier information only", on: true }];
  /** A field on the page whose id UI5 generates (a freestyle app's own input): its value. */
  plant = "1710";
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
      `sap.m.Input id=__input${this.n(1)} "Plant": value="${this.plant}"`,
      `sap.m.Table id=${TABLE} "Materials": columns: Material | Plant (${this.rows.length} rows)`,
      ...this.rows.map((r, i) => `  sap.m.ColumnListItem id=${this.rowId(i)} row: ${r.m} | ${r.p}`),
      ...(this.opened ? [`sap.m.Text id=${C}opened text="Opened ${this.opened}"`] : []),
      ...(this.dialog
        ? [
            `POPUP sap.m.Dialog id=__dialog${this.n(2)} "Select Material": title="Select Material"`,
            ...this.fields.map((f, i) => `  sap.m.Input id=__input${this.n(4 + 2 * i)} "${f}": value="${i === this.fields.indexOf(f) ? (this.typed[f] ?? "") : ""}"`),
            ...this.boxes.map((b, i) => `  sap.m.CheckBox id=__box${this.n(20 + i)} text="${b.label}" ${b.on ? "[x] checked" : "[ ] unchecked"}`),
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
      if (c.window === "main" && c.label === "Plant") this.plant = String(a.value);
      else if (c.window === "main") this.material = String(a.value);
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

/**
 * Records `actions` as the server does while a recording is on: the whole id is acted on, the handle written is kept.
 * An entry `{assert}` or `{capture}` marks a check or a capture on the screen the step before led to.
 */
async function record(sap: StockFiori, actions: Record<string, unknown>[]): Promise<{ t: SapTest; file: string }> {
  const dir = await mkdtemp(join(tmpdir(), "fiori-selectors-"));
  dirs.push(dir);
  const r = new Recorder({ dir, auto: false, by: "test", pollMs: 1 });
  const d = sap.driver();
  await r.start(d, await d.refresh(), "stock");
  for (const raw of actions) {
    if (raw.assert) {
      await r.assert(d, raw.assert as AssertInput);
      continue;
    }
    if (raw.capture) {
      await r.capture(d, raw.capture as CaptureInput);
      continue;
    }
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
    expect(t.steps[2]?.target).toEqual({ id: "__input104", type: "field", label: "Material", ui5: "sap.m.Input", popup: "Select Material" });
    expect(t.steps[3]?.target).toMatchObject({ id: "__dialog102-ok", type: "button", label: "OK", ui5: "sap.m.Button", popup: "Select Material" });
    expect(t.steps[1]?.target?.popup).toBeUndefined();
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
    expect(none.steps[2]?.failures[0]).toContain('no field "Material" in the popup "Select Material" now');
    expect(none.steps[2]?.failures[0]).toContain("nothing was sent");
    expect(sap.acts.some((a) => a.do === "set")).toBe(false);
    sap.fields = ["Material", "Material"];
    sap.acts = [];
    const two = await replay(sap.driver(), off, t, { pollMs: 1 });
    expect(two.steps[2]?.failures[0]).toContain('2 controls are field "Material" in the popup "Select Material"');
    expect(sap.acts.some((a) => a.do === "set")).toBe(false);
  });

  test("a step done in a popup is not taken to the page when the popup is not open", async () => {
    const sap = new StockFiori();
    const { t } = await record(sap, VALUE_HELP);
    // Without the f4 no value help opens: the page's own Material field is not typed into instead.
    const lost = { ...t, steps: t.steps.filter((_, i) => i !== 1) };
    const r = await replay(sap.driver(), off, lost, { pollMs: 1 });
    expect(r.steps[1]?.failures[0]).toContain('the step was done in the popup "Select Material", and none is open now');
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

  test("a file with no class for a generated id (0.8.4, or not in view when recorded) is refused, never typed into another field", async () => {
    for (const strip of [(s: SapTest["steps"][number]) => delete s.target, (s: SapTest["steps"][number]) => delete s.target?.ui5]) {
      const sap = new StockFiori();
      const { t } = await record(sap, VALUE_HELP);
      for (const s of t.steps) strip(s);
      sap.fields = ["Batch", "Material"];
      const r = await replay(sap.driver(), off, t, { pollMs: 1 });
      expect(r.passed).toBe(false);
      expect(r.steps[2]?.failures[0]).toContain("__input104 is a number UI5 gives anew on each load, and the recording keeps no class and label to find the control by");
      expect(r.steps[2]?.failures[0]).toContain("nothing was sent. Record the step again");
      expect([sap.typed, sap.acts.some((a) => a.do === "set")]).toEqual([{}, false]);
      // An id the app set still runs as before.
      expect(sap.acts.some((a) => a.do === "f4")).toBe(true);
    }
  });

  test("a popup of another title in front: the OK of the value help is not pressed there", async () => {
    const sap = new StockFiori();
    const { t } = await record(sap, VALUE_HELP);
    const screen = parseScreen(
      [
        `FIORI  ${APP}  system ZTS/100  user TESTER`,
        `PAGE Stock (#${APP})`,
        `POPUP sap.m.Dialog id=__dialog7 "Delete order 4711?": title="Delete order 4711?"`,
        `  sap.m.Button id=__dialog7-ok text="OK"`,
      ].join("\n"),
    );
    expect(fioriControl(screen, t.steps[3]!, "__dialog102-ok")).toEqual({ why: 'the step was done in the popup "Select Material", and the popup in front is "Delete order 4711?" (__dialog102-ok is a number UI5 gives anew on each load): nothing was sent' });
  });

  test("a list of suggestions in front is passed over: the field is found in its dialog, a page field on the page", () => {
    const view = (popover: boolean) =>
      parseScreen(
        [
          `FIORI  ${APP}  system ZTS/100  user TESTER`,
          `PAGE Stock (#${APP})`,
          `sap.m.Input id=__input2 "Batch": value=""`,
          `POPUP sap.m.Dialog id=__dialog1 "Select Material": title="Select Material"`,
          `  sap.m.Input id=__input4 "Material": value=""`,
          `  sap.m.Input id=__input6 "Batch": value=""`,
          ...(popover ? [`POPUP sap.m.Popover id=__popover1`, `  sap.m.StandardListItem id=__item3 title="TG11"`] : []),
        ].join("\n"),
      );
    const inDialog: SapTest["steps"][number] = { action: { do: "set", id: "__input9" }, on: { popup: "popup2" }, target: { id: "__input9", type: "field", label: "Batch", ui5: "sap.m.Input", popup: "Select Material" } };
    const onPage: SapTest["steps"][number] = { action: { do: "set", id: "__input9" }, on: { popup: "popup1" }, target: { id: "__input9", type: "field", label: "Batch", ui5: "sap.m.Input" } };
    for (const popover of [false, true]) {
      expect(fioriControl(view(popover), inDialog, "__input9")).toEqual({ id: "__input6" });
      expect(fioriControl(view(popover), onPage, "__input9")).toEqual({ id: "__input2" });
    }
  });

  test("a label is compared with its numbers: only a count in parentheses is set aside", () => {
    const screen = parseScreen(
      [
        `FIORI  ${APP}  system ZTS/100  user TESTER`,
        `PAGE Stock (#${APP})`,
        `sap.m.Button id=__button9 text="Order 4500000002"`,
        `sap.m.Link id=__link3 text="Plant 1010"`,
        `sap.m.Button id=__button4 text="Items (4)"`,
      ].join("\n"),
    );
    const step = (label: string, ui5: string, type: string): SapTest["steps"][number] => ({ action: { do: "press", id: "__x1" }, target: { id: "__x1", type, label, ui5 } });
    expect(fioriControl(screen, step("Order 4500000001", "sap.m.Button", "button"), "__x1")).toMatchObject({ why: expect.stringContaining('no button "Order 4500000001" on the page now') });
    expect(fioriControl(screen, step("Plant 1710", "sap.m.Link", "text"), "__x1")).toMatchObject({ why: expect.stringContaining("nothing was sent") });
    expect(fioriControl(screen, step("Items (3)", "sap.m.Button", "button"), "__x1")).toEqual({ id: "__button4" });
  });
});

describe("a check on a control whose id UI5 generates (SAP-51 defect R)", () => {
  /** The value help open, then a check on its checkbox by the id it has on this load. */
  const CHECKED = [OPEN, { do: "f4", id: "MaterialInput" }, { assert: { check: "checked", id: "__box120" } }];

  test("the check keeps the checkbox's class and popup next to its label, as a step's target does", async () => {
    const { t } = await record(new StockFiori(), CHECKED);
    expect(t.steps[1]?.expect).toEqual([{ check: "checked", op: "equals", value: "true", id: "__box120", type: "checkbox", label: "Supplier information only", ui5: "sap.m.CheckBox", popup: "Select Material" }]);
  });

  test("another load, other numbers: the check reads the checkbox of that label, not the id it had (live: __box20 was __box0)", async () => {
    const sap = new StockFiori();
    const { t } = await record(sap, CHECKED);
    sap.base = 300;
    const r = await replay(sap.driver(), off, t, { pollMs: 1 });
    expect([r.passed, r.steps.flatMap((s) => s.failures)]).toEqual([true, []]);
    expect(r.steps[1]?.passed.join(" ")).toContain('"Supplier information only" (__box120) is checked');
    expect(r.steps[1]?.warnings.join(" ")).toContain("__box120 was found as __box320");
  });

  test("the number names another checkbox now: the check reads its own one and fails, never ok on the other", async () => {
    const sap = new StockFiori();
    const { t } = await record(sap, CHECKED);
    // Same numbers, other order: __box120 is "Batches only" (ticked) on this load, and the recorded one is not ticked.
    sap.boxes = [
      { label: "Batches only", on: true },
      { label: "Supplier information only", on: false },
    ];
    const r = await replay(sap.driver(), off, t, { pollMs: 1 });
    expect(r.passed).toBe(false);
    expect(r.steps[1]?.failures.join(" ")).toContain('"Supplier information only" (__box120) is not checked');
  });

  test("no checkbox of that label, or two: the check fails and says why", async () => {
    const sap = new StockFiori();
    const { t } = await record(sap, CHECKED);
    sap.boxes = [{ label: "Batches only", on: true }];
    const none = await replay(sap.driver(), off, t, { pollMs: 1 });
    expect(none.steps[1]?.failures.join(" ")).toContain('no checkbox "Supplier information only" in the popup "Select Material" now');
    sap.boxes = [
      { label: "Supplier information only", on: true },
      { label: "Supplier information only", on: true },
    ];
    const two = await replay(sap.driver(), off, t, { pollMs: 1 });
    expect(two.passed).toBe(false);
    expect(two.steps[1]?.failures.join(" ")).toContain('2 controls are checkbox "Supplier information only" in the popup "Select Material"');
  });

  test("a check of a file without the class (recorded before) fails and says to record it again, never reads the number", async () => {
    const sap = new StockFiori();
    const { t } = await record(sap, CHECKED);
    for (const c of t.steps[1]?.expect ?? []) delete c.ui5;
    // The number still names a ticked checkbox, of another label: no pass on it.
    sap.boxes = [
      { label: "Batches only", on: true },
      { label: "Supplier information only", on: false },
    ];
    const r = await replay(sap.driver(), off, t, { pollMs: 1 });
    expect(r.passed).toBe(false);
    expect(r.steps[1]?.failures.join(" ")).toContain("__box120 is a number UI5 gives anew on each load");
    expect(r.steps[1]?.failures.join(" ")).toContain("record it again");
  });

  test("refused when recorded on a control a replay could not tell apart: two of that label, or a number not on the screen", async () => {
    const sap = new StockFiori();
    sap.boxes = [
      { label: "Supplier information only", on: true },
      { label: "Supplier information only", on: false },
    ];
    await expect(record(sap, CHECKED)).rejects.toThrow('Not recorded: 2 controls are checkbox "Supplier information only" in the popup "Select Material"');
    await expect(record(new StockFiori(), [OPEN, { do: "f4", id: "MaterialInput" }, { assert: { check: "visible", id: "__box999", equals: "false" } }])).rejects.toThrow("__box999 is a number UI5 gives anew on each load, and no control has it now");
  });

  test("a field on the page by a generated id: checked by its label on the page, not in a popup of the same label", async () => {
    const sap = new StockFiori();
    const { t } = await record(sap, [OPEN, { assert: { check: "field", id: "__input101" } }]);
    expect(t.steps[0]?.expect?.[0]).toMatchObject({ id: "__input101", label: "Plant", ui5: "sap.m.Input", value: "1710" });
    expect(t.steps[0]?.expect?.[0]?.popup).toBeUndefined();
    sap.base = 700;
    const r = await replay(sap.driver(), off, t, { pollMs: 1 });
    expect([r.passed, r.steps.flatMap((s) => s.failures)]).toEqual([true, []]);
  });

  test("a capture from a field by a generated id reads the field of that label on the next load", async () => {
    const sap = new StockFiori();
    const { t } = await record(sap, [OPEN, { capture: { name: "plant", from: "field", id: "__input101" } }]);
    expect(t.steps[0]?.capture?.[0]).toMatchObject({ var: "plant", id: "__input101", label: "Plant", ui5: "sap.m.Input" });
    sap.base = 700;
    sap.plant = "1010";
    const r = await replay(sap.driver(), off, t, { pollMs: 1 });
    expect(r.passed).toBe(true);
    expect(r.steps[0]?.passed).toContain('${plant} = "1010"');
  });
});

const SPACE = "Launchpad-openFLPPage";

/**
 * A launchpad spaces page: tiles whose ids UI5 numbers on each load (`__tile247`), each a GenericTile line with its
 * header and subheader, as surfaces/fiori/page/look.ts writes the full view. Pressing one opens its app. Judged by the real rules.
 */
class SpaceFiori implements Surface {
  readonly name = "fiori" as const;
  base = 240;
  tiles = [
    { header: "Manage Purchase Orders", sub: "", href: "#PurchaseOrder-manage" },
    { header: "Manage Sales Orders", sub: "", href: "#SalesOrder-manage" },
    { header: "Manage Sales Orders", sub: "Version 2", href: "#SalesOrder-manageV2" },
    { header: "Create Purchase Order", sub: "Advanced", href: "#PurchaseOrder-manage?preferredMode=create" },
  ];
  opened: string | undefined;
  acts: Action[] = [];
  judged: string[] = [];

  get info(): SessionInfo {
    const t = this.opened?.replace(/^#/, "").replace(/\?.*$/, "") ?? SPACE;
    return { id: "fake:space", surface: "fiori", system: "ZTS", client: "100", where: "fake tab", transaction: t, title: this.opened ? "App" : "Purchasing" };
  }
  private tileId = (i: number) => `__tile${this.base + i}`;
  view(): string {
    if (this.opened) return [`FIORI  ${this.info.transaction}  system ZTS/100  user TESTER`, `PAGE App (${this.opened})`, `sap.m.Title id=__title1 text="App"`].join("\n");
    return [
      `FIORI  ${SPACE}  system ZTS/100  user TESTER`,
      `PAGE Purchasing (#${SPACE}?pageId=P1&spaceId=S1)`,
      ...this.tiles.map((t, i) => `sap.m.GenericTile id=${this.tileId(i)} header="${t.header}"${t.sub ? ` subheader="${t.sub}"` : ""}`),
    ].join("\n");
  }
  driver(): Driver {
    const self = this;
    const tileOf = (id: string) => self.tiles.find((_, i) => self.tileId(i) === id);
    return {
      get info() {
        return self.info;
      },
      refresh: async () => self.info,
      valid: async () => true,
      look: async () => self.view(),
      assess: async (a: Action): Promise<Assessment> => {
        self.judged.push(String(a.id ?? a.do));
        const t = tileOf(String(a.id));
        return assessAction(a, t && { type: "sap.m.GenericTile", id: String(a.id), text: t.header, href: t.href }, { language: "EN" });
      },
      act: async (a: Action) => {
        self.acts.push(a);
        const t = tileOf(String(a.id));
        if (!t) throw new ActionError(`No control ${String(a.id)} on this screen.`);
        self.opened = t.href;
        return `press ${String(a.id)}`;
      },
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

/** Records presses on a spaces page; the page is back on the space, numbered anew, before the replay. */
async function recordSpace(sap: SpaceFiori, ids: string[]): Promise<SapTest> {
  const dir = await mkdtemp(join(tmpdir(), "fiori-tiles-"));
  dirs.push(dir);
  const r = new Recorder({ dir, auto: false, by: "test", pollMs: 1 });
  const d = sap.driver();
  await r.start(d, await d.refresh(), "tile");
  for (const id of ids) {
    const a = normalizeAction({ do: "press", id });
    const j = await d.assess(a);
    await r.act(d, a, j.risk, () => d.act(a), a.id);
  }
  const { path } = await r.stop();
  Object.assign(sap, { acts: [], judged: [], opened: undefined });
  return parseTest(await readFile(path, "utf8"));
}

describe("a launchpad tile is recorded with its header and subheader (SAP-51 defect S)", () => {
  test("the tile's header is its label; a subheader is kept with it", async () => {
    const sap = new SpaceFiori();
    expect((await recordSpace(sap, ["__tile240"])).steps[0]?.target).toEqual({ id: "__tile240", type: "GenericTile", label: "Manage Purchase Orders", ui5: "sap.m.GenericTile" });
    expect((await recordSpace(sap, ["__tile242"])).steps[0]?.target?.label).toBe("Manage Sales Orders - Version 2");
  });

  test("replayed on a page that numbered its tiles anew and in another order: the tile of that header and subheader opens", async () => {
    const sap = new SpaceFiori();
    const t = await recordSpace(sap, ["__tile242"]);
    expect(hints(t).join(" ")).not.toContain("without a label");
    sap.tiles.reverse();
    sap.base = 900;
    const r = await replay(sap.driver(), off, t, { pollMs: 1 });
    expect([r.passed, r.steps.flatMap((s) => s.failures)]).toEqual([true, []]);
    expect(sap.opened).toBe("#SalesOrder-manageV2");
    expect(sap.acts.map((a) => a.id)).toEqual(["__tile901"]);
  });

  test("writes off: a tile that opens an app in create mode, found by its header on another load, is refused and not pressed", async () => {
    const sap = new SpaceFiori();
    const t = await recordSpace(sap, ["__tile243"]);
    expect(t.steps[0]).toMatchObject({ risk: "commit", target: { label: "Create Purchase Order - Advanced" } });
    sap.base = 500;
    const r = await replay(sap.driver(), off, t, { pollMs: 1 });
    expect(r.passed).toBe(false);
    expect(["refused", "prepared"]).toContain(r.steps[0]?.outcome ?? "");
    expect([sap.acts, sap.opened]).toEqual([[], undefined]);
    expect(sap.judged).toContain("__tile503");
  });

  test("writes on: that tile is pressed once, by its new id", async () => {
    const sap = new SpaceFiori();
    const t = await recordSpace(sap, ["__tile243"]);
    sap.base = 500;
    const r = await replay(sap.driver(), on, t, { pollMs: 1 });
    expect([r.passed, sap.opened]).toEqual([true, "#PurchaseOrder-manage?preferredMode=create"]);
    expect(sap.acts.map((a) => a.id)).toEqual(["__tile503"]);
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
    const t = { format: "sap-gui-test/1", name: "t", recorded: { at: "x", surface: "fiori" }, start: {}, variables: {}, steps: [{ action: OPEN }, { action: { do: "press", id: "__button7" }, target: { id: "__button7", type: "button", ui5: "sap.m.Button" } }, { action: { do: "press", id: "__button8" }, target: { id: "__button8", type: "button", label: "OK", ui5: "sap.m.Button" } }, { action: { do: "set", id: "__input4", value: "x" } }, { action: { do: "press", id: "__button5" }, target: { id: "__button5", type: "button", label: "OK" } }] } as SapTest;
    const said = hints(t).join(" ");
    expect(said).toContain("Step 2 acts on an id UI5 numbers anew on each load, on a control without a label");
    expect(said).toContain("Steps 4, 5 act on an id UI5 numbers anew on each load, on a control that was not in view when recorded: a replay refuses them and sends nothing");
  });
});
