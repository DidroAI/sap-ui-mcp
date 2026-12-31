/**
 * SAP-230: a native Fiori page read as controls, and what that gives: a recorded section select that loads again,
 * field, title and state checks, the SDK's field, button, popup and status, a replay that fails on an error SAP shows,
 * and a clean start under the guard. The views are written as surfaces/fiori/page/look.ts writes the full view; synthetic, no SAP data.
 * What broke live on 2026-12-21 (SAP-50) is named B1, B5... in the test names.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { normalizeAction } from "../../src/guard/action.js";
import { asFresh, asJudged, isFresh, orAppOf, policyFromEnv } from "../../src/guard/guard.js";
import { resetMasker, useMasker } from "../../src/mask/mask.js";
import { type Action, ActionError, type Assessment, type Driver, type LookOptions, type SessionInfo, type Surface } from "../../src/core/types.js";
import { assessAction } from "../../src/surfaces/fiori/risk.js";
import { evaluate } from "../../src/record/checks.js";
import { parseTest, type SapTest, serializeTest } from "../../src/view/format.js";
import { hints, Recorder } from "../../src/record/recorder.js";
import { replay } from "../../src/record/replay.js";
import { editableOf, locate, parseScreen } from "../../src/view/screen.js";
import { replayFailureContext } from "../../src/runner/error-context.js";
import { connect } from "../../src/sdk/index.js";

const LIST = "test.orders::OrderList--fe::FilterBar::Order";
const OBJ = "test.orders::OrderObjectPage--fe";
const SECTION = `${OBJ}::FacetSection::OrderItems`;

/**
 * A launchpad with one app, #Order-manage: a filter bar (Order, Go), a list, an order's page with sections. As live: an
 * open of the app on screen does nothing, a filter's token stays, the same token twice is an error and Go then opens an
 * error dialog. Judged by the real Fiori rules (risk.ts).
 */
class FakeFiori implements Surface {
  readonly name = "fiori" as const;
  info: SessionInfo = { id: "fake:fiori", surface: "fiori", system: "ZTS", client: "100", where: "fake tab", transaction: "Shell-home", title: "Home" };
  tokens: string[] = [];
  invalid = "";
  page: "list" | "object" | "home" = "home";
  section = "General";
  /** A dialog open now: what it says, its buttons, and whether Escape closes it. */
  dialog: { title: string; text: string; error?: boolean; escape?: boolean; ui5?: string } | undefined;
  toast = "";
  tour = false;
  dirty = false;
  /** The app opens with this dialog. */
  greets: FakeFiori["dialog"];
  acts: (Action & { fresh?: true })[] = [];

  view(): string {
    const at = this.page === "home" ? "Home (#Shell-home)" : this.page === "list" ? "Manage Test Orders (#Order-manage&/)" : "Test Order 7000 (Standard) - Order (#Order-manage&/Order('7000'))";
    const bad = this.invalid ? ` (error: ${this.invalid})` : "";
    const d = this.dialog;
    return [
      `FIORI  ${this.page === "home" ? "Shell-home" : "Order-manage"}  system ZTS/100  user TESTER`,
      `PAGE ${at}`,
      ...(this.tour ? ["NOTE SAP Companion's Quick Tour covers the page, so nothing under it can be clicked: ask the user to close it with its own Close button (Escape does not close it)."] : []),
      ...(d
        ? [
            `POPUP ${d.ui5 ?? "sap.m.Dialog"} id=__dialog7 "${d.title} ${d.text}":${d.title ? ` title="${d.title}"` : ""}${d.error ? " (error)" : ""}`,
            `  sap.m.Text id=__text9 text="${d.text}"`,
            '  sap.m.Button id=__mbox-btn-1 text="Close"',
          ]
        : []),
      'sap.ushell.ShellBarButton id=shellbar:help text="Help"',
      ...(this.page === "list"
        ? [
            `sap.ui.mdc.FilterField id=${LIST}::FilterField::Order "Order": label="Order"${bad}`,
            `  sap.ui.mdc.field.FieldMultiInput id=${LIST}::FilterField::Order-inner "Order":${this.invalid ? ` value="7000"${bad}` : ""} (f4) {value:x}`,
            ...this.tokens.map((t, i) => `    sap.m.Token id=__token${i} "Order": text="=${t}"`),
            `sap.m.Button id=${LIST}-btnSearch text="Go"`,
            `sap.m.Table id=${LIST}::Table-innerTable "Orders": columns: Order | Customer (1 rows)`,
          ]
        : []),
      ...(this.page === "object"
        ? [
            `sap.ui.comp.smartfield.SmartField id=__xmlview3--Header::Supplier::Field "Supplier": value="S-01" {value:Supplier}`,
            `  sap.m.Text id=__xmlview3--Header::Supplier::Field-text "Supplier": text="Test Supplier (S-01)" {text:Supplier}`,
            `sap.m.CheckBox id=${OBJ}::Blocked "Blocked": [ ] unchecked (disabled)`,
            `sap.m.MenuButton id=${OBJ}::Create text="Create"`,
            `  sap.m.Button id=${OBJ}::Create-internalBtn text="Create"`,
            `sap.uxap.ObjectPageSection id=${SECTION} title="Items"${this.section === "Items" ? " (selected)" : ""}`,
            `sap.m.Button id=${OBJ}::StandardAction::Save text="Save"`,
          ]
        : []),
      ...(this.toast ? [`TOAST "${this.toast}"`] : []),
    ].join("\n");
  }

  private run(a: Action): string {
    this.toast = "";
    const id = String(a.id ?? "");
    if (a.do === "open") {
      const app = String(a.app).replace(/^#/, "").split(/[?&]/)[0];
      const fresh = isFresh(a);
      if (fresh && this.dirty) throw new ActionError("the page holds unsaved input");
      const to = app === "Shell-home" ? "home" : "list";
      // The app on screen already: nothing happens, unless the tab is reloaded.
      if (!fresh && this.page === to) return "this app is already on screen";
      if (fresh) Object.assign(this, { tokens: [], invalid: "", dialog: this.greets });
      this.page = to;
      return `open ${a.app}`;
    }
    if (a.do === "key" && a.key === "Escape") {
      if (this.dialog && this.dialog.escape !== false) this.dialog = undefined;
      return "key Escape";
    }
    if (this.tour) throw new ActionError("covered");
    if (id === "__mbox-btn-1") this.dialog = undefined;
    else if (this.dialog) throw new ActionError("a popup covers it");
    else if (a.do === "set") {
      if (this.tokens.includes(String(a.value))) this.invalid = `Value "${a.value}" already exists`;
      else this.tokens.push(String(a.value));
    } else if (id.endsWith("btnSearch")) {
      if (this.invalid) this.dialog = { title: "Error", text: "You have entered inconsistent data.", error: true };
      else this.page = "object";
    } else if (a.do === "select") this.section = "Items";
    else if (id.endsWith("Save")) this.toast = "Order saved";
    else throw new ActionError(`No control ${id} on this screen.`);
    return `${a.do} ${id}`;
  }

  driver(): Driver {
    const self = this;
    return {
      get info() {
        return self.info;
      },
      refresh: async () => (self.info = { ...self.info, transaction: self.page === "home" ? "Shell-home" : "Order-manage" }),
      valid: async () => true,
      look: async (_o: LookOptions) => self.view(),
      assess: async (a: Action): Promise<Assessment> => {
        if (a.do === "open" || a.do === "key") return assessAction(a, undefined);
        const id = String(a.id);
        const screen = parseScreen(self.view());
        const c = locate(screen, id)?.control ?? (id === "Items" ? locate(screen, SECTION)?.control : undefined);
        const dialog = self.dialog && c?.window !== "main" ? { type: "sap.m.Dialog", title: self.dialog.title, text: `${self.dialog.title} ${self.dialog.text} ${c?.label}`, buttons: [c?.label ?? ""] } : undefined;
        const judged = assessAction(a, c && { type: c.ui5 ?? "", id: c.id, text: c.label, ...(dialog ? { dialog } : {}) }, { language: "EN" });
        return c && c.id !== a.id ? { ...judged, resolved: c.id, named: true } : judged;
      },
      act: async (a: Action) => {
        self.acts.push({ ...a, ...(isFresh(a) ? { fresh: true as const } : {}) });
        return self.run(a);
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

const off = policyFromEnv({ SAP_WRITE: "off" });
const on = policyFromEnv({ SAP_WRITE: "on" });
const step = (action: Record<string, unknown>, more: Partial<SapTest["steps"][number]> = {}) => ({ action, risk: "navigate", ...more });
const recording = (steps: SapTest["steps"], start = "Order-manage"): SapTest =>
  ({ format: "sap-gui-test/1", name: "t", recorded: { at: "2026-12-21T00:00:00Z", surface: "fiori", actor: "agent" }, start: { transaction: start }, variables: {}, steps }) as SapTest;
const OPEN = step({ do: "open", app: "#Order-manage" });
const FILTER = step({ do: "set", id: "Order-inner", value: "7000" }, { risk: "read" });
const GO = step({ do: "press", id: "btnSearch" }, { risk: "read" });

const dirs: string[] = [];
afterEach(async () => {
  resetMasker();
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});
async function recorder() {
  const dir = await mkdtemp(join(tmpdir(), "fiori-parity-"));
  dirs.push(dir);
  return new Recorder({ dir, auto: false, by: "test", pollMs: 1 });
}
/** An action as the server runs it while a recording is on: the whole id is acted on, the handle written is kept. */
async function act(r: Recorder, d: Driver, raw: Record<string, unknown>) {
  const a = normalizeAction(raw);
  const j = await d.assess(a);
  const acting = j.resolved ? { ...a, id: j.resolved } : a;
  return r.act(d, acting, j.risk, () => d.act(acting), a.id);
}

describe("a Fiori view as controls", () => {
  const sap = new FakeFiori();
  sap.page = "list";
  sap.tokens = ["7000", "7001"];
  const list = parseScreen(sap.view());
  sap.page = "object";
  const object = parseScreen(sap.view());

  test("fields by the handle the view gives: a filter's tokens, a smart field's shown text, not its raw key", () => {
    expect(locate(list, "Order-inner")?.control).toMatchObject({ type: "field", label: "Order", value: "=7000, =7001", window: "main" });
    expect(locate(list, "FilterField::Order")?.control.value).toBe("=7000, =7001");
    expect(locate(object, "Supplier::Field")?.control).toMatchObject({ type: "field", label: "Supplier", value: "Test Supplier (S-01)" });
    expect(editableOf(locate(list, "Order-inner")!.control)).toBe(true);
    expect(editableOf(locate(object, "Supplier::Field")!.control)).toBe(false);
    expect(locate(object, "Blocked")?.control).toMatchObject({ type: "checkbox", value: "false" });
  });

  test("a tail several controls share, or one too short, names none", () => {
    const two = parseScreen(['FIORI  A-b', "PAGE A (#A-b)", 'sap.m.Input id=v1--x-inner "X": value="1"', 'sap.m.Input id=v2--y-inner "Y": value="2"'].join("\n"));
    expect(locate(two, "inner")).toBeUndefined();
    expect(locate(two, "x-inner")?.control.value).toBe("1");
    expect(locate(two, "ner")).toBeUndefined();
  });

  test("a value that holds quotes and what looks like the view's own marks stays one value", () => {
    const p = parseScreen(["FIORI  A-b", "PAGE A (#A-b)", 'sap.m.Input id=v--name "Name": value="5" pipe" placeholder="Enter "x"" (read-only) {value:Name}'].join("\n"));
    expect(locate(p, "name")?.control.value).toBe('5" pipe');
  });

  test("the page's title, with parentheses of its own; a popup's in front", () => {
    expect([list.title, object.title]).toEqual(["Manage Test Orders", "Test Order 7000 (Standard) - Order"]);
    sap.dialog = { title: "Select Order", text: "Pick one." };
    const p = parseScreen(sap.view());
    expect([p.title, p.windows.map((w) => w.id), locate(p, "__mbox-btn-1")?.control.window]).toEqual(["Select Order", ["main", "popup1"], "popup1"]);
    sap.dialog = undefined;
  });

  test("a launchpad with a Web GUI app in its frame is read as Web GUI, as before", () => {
    const p = parseScreen(["FIORI  Shell-startGUI", "PAGE x (#Shell-startGUI)", 'sap.m.Button id=b text="Go"', "WEBGUI FRAME (x)", "TRANSACTION VA03  PROGRAM P  SCREEN 1  SYSTEM ZTS", 'WINDOW wnd[0]  "Display"', "wnd[0]/tbar[0]/btn[3]  button  Back"].join("\n"));
    expect([p.surface, p.windows.length, p.controls.map((c) => c.id)]).toEqual([undefined, 1, ["wnd[0]/tbar[0]/btn[3]"]]);
  });
});

describe("recording on Fiori", () => {
  test("B1: a section selected by its title is recorded and loads again", async () => {
    const sap = new FakeFiori();
    const d = sap.driver();
    const r = await recorder();
    const said = await r.start(d, await d.refresh(), "sections");
    expect(said).toContain('Begin with {"do":"open","app":"#<app intent>"}');
    expect(said).not.toContain("/n<transaction>");
    for (const a of [OPEN, FILTER, GO]) await act(r, d, a.action as Record<string, unknown>);
    await act(r, d, { do: "select", id: "Items" });
    const { path } = await r.stop();
    const t = parseTest(await readFile(path, "utf8"));
    expect(t.steps[3]).toMatchObject({ action: { do: "select", id: "Items" }, target: { id: SECTION, type: "section", label: "Items" } });
    expect((await replay(d, off, t, { pollMs: 1 })).passed).toBe(true);
  });

  test("B1: a recording of 0.8.4, whose target has the section's id alone, loads; a target of another control does not", () => {
    const v2 = "test.po::ObjectPage.view.Details::C_OrderTP--ItemsFacet::Section";
    const load = (target: Record<string, string>, id = "Items", surface = "fiori") => () => {
      const t = recording([step({ do: "select", id }, { target } as never)]);
      return parseTest(JSON.stringify({ ...t, recorded: { ...t.recorded, surface } }));
    };
    expect(load({ id: SECTION })).not.toThrow();
    expect(load({ id: v2 })).not.toThrow();
    expect(load({ id: "x--btnGo" })).toThrow("is not the control the action acts on");
    expect(load({ id: SECTION, label: "Prices" })).toThrow("is not the control the action acts on");
    expect(load({ id: SECTION }, "x--ItemsFacet::Other")).toThrow("is not the control the action acts on");
    expect(load({ id: SECTION }, "Items", "webgui")).toThrow("is not the control the action acts on");
  });

  test("T (SAP-230, 2026-12-22): assert refuses a field whose data has not come, with or without a value; loaded, it records", async () => {
    const sap = new FakeFiori();
    const d = sap.driver();
    const r = await recorder();
    await r.start(d, await d.refresh(), "checks");
    for (const a of [OPEN, FILTER, GO]) await act(r, d, a.action as Record<string, unknown>);
    const view = sap.view.bind(sap);
    sap.view = () => view().replace(/value="S-01" \{value:Supplier\}\n.*\n/, "(not loaded yet: select its section) {value:Supplier}\n");
    await expect(r.assert(d, { check: "field", id: "Supplier::Field" })).rejects.toThrow("its value has not loaded yet: select its section first");
    for (const equals of ["", "Test Supplier (S-01)"]) await expect(r.assert(d, { check: "field", id: "Supplier::Field", equals })).rejects.toThrow("not loaded");
    sap.view = view;
    expect(await r.assert(d, { check: "field", id: "Supplier::Field" })).toContain('is "Test Supplier (S-01)"');
  });

  test("B7: field, title, visible, editable and checked checks hold and replay; the id is kept as written", async () => {
    const sap = new FakeFiori();
    const d = sap.driver();
    const r = await recorder();
    await r.start(d, await d.refresh(), "checks");
    for (const a of [OPEN, FILTER, GO]) await act(r, d, a.action as Record<string, unknown>);
    expect(await r.assert(d, { check: "field", id: "Supplier::Field" })).toContain('"Supplier" (Supplier::Field) is "Test Supplier (S-01)"');
    await r.assert(d, { check: "title", contains: "7000" });
    await r.assert(d, { check: "editable", id: "Supplier::Field", equals: "false" });
    await r.assert(d, { check: "checked", id: "Blocked", equals: "false" });
    await r.assert(d, { check: "visible", id: "Order-inner", equals: "false" });
    await expect(r.assert(d, { check: "field", id: "Nope::Field" })).rejects.toThrow("scroll to the control first");
    await expect(r.assert(d, { check: "field", id: "Supplier::Field", equals: "Other" })).rejects.toThrow("does not hold");
    const { test: t } = await r.stop();
    // Not "__xmlview3--...": the number is another on the next load.
    expect(t.steps[2]?.expect?.[0]).toMatchObject({ check: "field", id: "Supplier::Field", label: "Supplier", type: "field" });
    const ok = await replay(d, off, t, { pollMs: 1 });
    expect([ok.passed, ok.steps[2]?.passed.length]).toEqual([true, 5]);
    const other = structuredClone(t);
    other.steps[2]!.expect![0]!.value = "Another Supplier";
    expect((await replay(d, off, other, { pollMs: 1 })).steps[2]?.failures[0]).toContain('is not "Another Supplier"');
  });

  test("SAP_MASK_FIELDS: a listed Fiori field gives no check, and its value is in no line of the file", async () => {
    useMasker({ SAP_MASK_FIELDS: "Supplier" });
    const sap = new FakeFiori();
    const d = sap.driver();
    const r = await recorder();
    await r.start(d, await d.refresh(), "masked");
    for (const a of [OPEN, FILTER, GO]) await act(r, d, a.action as Record<string, unknown>);
    await expect(r.assert(d, { check: "field", id: "Supplier::Field" })).rejects.toThrow("SAP_MASK_FIELDS");
    const { path } = await r.stop();
    expect(await readFile(path, "utf8")).not.toContain("Test Supplier");
  });

  test("SAP_MASK_FIELDS: the message of a listed field in error is not written with its value", () => {
    useMasker({ SAP_MASK_FIELDS: "Order" });
    const sap = new FakeFiori();
    Object.assign(sap, { page: "list", tokens: ["7000"], invalid: 'Value "7000" already exists' });
    const view = sap.view();
    const s = parseScreen(view);
    expect(s.status?.text).toContain("7000");
    const file = serializeTest(recording([{ ...OPEN, after: { transaction: "Order-manage", status: s.status! }, screen: view }] as never));
    expect(file).not.toContain("7000");
  });
});

describe("replay on Fiori: errors (B6)", () => {
  test("the error dialog after Go fails that step, with SAP's words, not the next one", async () => {
    const sap = new FakeFiori();
    const dup = recording([OPEN, FILTER, FILTER, GO, step({ do: "select", id: "Items" })]);
    const r = await replay(sap.driver(), off, dup, { pollMs: 1 });
    // The field in error is said at the step that left it.
    expect(r.steps.map((s) => s.outcome)).toEqual(["pass", "pass", "fail", "skipped", "skipped"]);
    expect(r.steps[2]?.failures).toEqual(['SAP reported an error: Order: Value "7000" already exists']);
    // With that error recorded, the dialog after Go is the next failure.
    const known = recording([OPEN, FILTER, { ...FILTER, after: { status: { type: "E", text: 'Order: Value "${n}" already exists' } } }, GO] as never);
    known.variables = { n: { value: "7000" } };
    const r2 = await replay(new FakeFiori().driver(), off, known, { pollMs: 1 });
    expect(r2.steps[3]?.failures).toEqual(["SAP reported an error: Error: You have entered inconsistent data.", 'SAP reported an error: Order: Value "7000" already exists']);
  });

  test("a toast is no error; a dialog the recording does not have stops the step and is not answered", async () => {
    const sap = new FakeFiori();
    sap.greets = { title: "What is new", text: "Read this." };
    const r = await replay(sap.driver(), off, recording([{ ...OPEN, after: { transaction: "Order-manage", title: "Manage Test Orders" } }] as never), { pollMs: 1, leaveOnFailure: false });
    expect(r.steps[0]?.failures[0]).toContain('popup "What is new"');
    expect(sap.acts.some((a) => a.id === "__mbox-btn-1")).toBe(false);
    // A list of suggestions is no dialog.
    sap.greets = { title: "", text: "7000", ui5: "sap.m.Popover" };
    expect((await replay(sap.driver(), off, recording([{ ...OPEN, after: { transaction: "Order-manage", title: "Manage Test Orders" } }] as never), { pollMs: 1 })).passed).toBe(true);
  });
});

describe("replay on Fiori: a dialog the recording has", () => {
  const opened = async (title: string, now: string, options: Record<string, unknown> = {}) => {
    const sap = new FakeFiori();
    sap.greets = { title, text: "Lines." };
    const d = sap.driver();
    const r = await recorder();
    await r.start(d, await d.refresh(), "dialog");
    await d.act(asFresh(normalizeAction({ do: "open", app: "#Order-manage" })));
    Object.assign(sap, { page: "home", dialog: undefined });
    // The app greets with its dialog, as a fresh open does.
    const run = sap.driver();
    const act0 = run.act;
    run.act = (a) => act0(a.do === "open" ? asFresh(a) : a);
    await act(r, run, OPEN.action as Record<string, unknown>);
    const { path } = await r.stop();
    const t = parseTest(await readFile(path, "utf8"));
    sap.greets = { title: now, text: "Lines." };
    return { t, r: await replay(sap.driver(), off, t, { pollMs: 1, ...options }) };
  };
  test("its title may differ in numbers", async () => {
    const { t, r } = await opened("Items (3)", "Items (4)");
    expect(t.steps[0]?.after).toMatchObject({ title: "Items (3)", popup: "popup1" });
    expect([r.passed, r.steps[0]?.failures, r.steps[0]?.warnings]).toEqual([true, [], []]);
  });
  test("another dialog fails the step, and says which was recorded; loose: a note", async () => {
    const { r } = await opened("Items (3)", "Delete?");
    expect(r.steps[0]?.failures[0]).toContain('SAP showed a popup "Delete?" here, the recording "Items (3)"');
    const { r: loose } = await opened("Items (3)", "Delete?", { screens: "loose" });
    expect([loose.passed, loose.steps[0]?.warnings.length]).toEqual([true, 1]);
  });
});

describe("replay on Fiori: the clean start (B5), under the guard", () => {
  test("a second replay in the same tab passes: the app is opened fresh, old tokens are gone", async () => {
    const sap = new FakeFiori();
    const t = recording([OPEN, FILTER, GO]);
    for (let i = 0; i < 2; i++) {
      sap.page = "list";
      const r = await replay(sap.driver(), off, t, { pollMs: 1 });
      expect([r.passed, r.steps.flatMap((s) => s.failures)]).toEqual([true, []]);
    }
    expect(sap.acts.filter((a) => a.fresh).map((a) => a.app)).toEqual(["#Order-manage", "#Order-manage"]);
  });

  test("a recording that does not begin with open starts in the app it was recorded in", async () => {
    const sap = new FakeFiori();
    expect((await replay(sap.driver(), off, recording([FILTER, GO]), { pollMs: 1 })).passed).toBe(true);
    expect(sap.acts[0]).toMatchObject({ do: "open", app: "#Order-manage", fresh: true });
    // No app named: said, and run from the screen as it is.
    const other = new FakeFiori();
    other.page = "list";
    const r = await replay(other.driver(), off, recording([FILTER], "Shell-startGUI"), { pollMs: 1 });
    expect([r.passed, r.before]).toEqual([true, ["the recording names no launchpad app to open: it ran from the screen as it was"]]);
  });

  test("popups left open are closed with Escape, else with their Close button; one that stays stops the run", async () => {
    const sap = new FakeFiori();
    Object.assign(sap, { page: "list", dialog: { title: "Error", text: "Old.", error: true } });
    const r = await replay(sap.driver(), off, recording([OPEN]), { pollMs: 1 });
    expect([r.passed, r.before]).toEqual([true, ['popup "Error" was open: closed it with Escape']]);
    Object.assign(sap, { acts: [], dialog: { title: "Notice", text: "Stays on Escape.", escape: false } });
    const r2 = await replay(sap.driver(), off, recording([OPEN]), { pollMs: 1 });
    expect([r2.passed, r2.before]).toEqual([true, ['popup "Notice" was open: pressed Close']]);
  });

  // Review of 0.9.0: as on SAP GUI, the start sends no action the guard rates a write with writes off, writes on too: it
  // would run unrecorded, before step 1. Two ways: Escape rated a write is refused and nothing is sent; navigate, sent.
  for (const what of ["Escape", "Close"] as const)
    for (const writes of [true, false])
      test(`writes on, a popup's ${what} the guard rates ${writes ? "a write (with writes off): refused, nothing sent before step 1 (guard)" : "navigate: sent, the replay runs"}`, async () => {
        const sap = new FakeFiori();
        Object.assign(sap, { page: "list", dialog: { title: "Notice", text: "Old.", escape: what === "Escape" } });
        const d = sap.driver();
        const assess = d.assess.bind(d);
        const asked: string[] = [];
        const rated = (a: Action) => (what === "Escape" ? a.do === "key" && a.key === "Escape" : a.do === "press" && a.id === "__mbox-btn-1");
        d.assess = async (a, o) => {
          if (rated(a)) asked.push(o?.writes ?? "");
          return writes && rated(a) && o?.writes === "off" ? { risk: "commit", reason: "posts the draft" } : assess(a, o);
        };
        const r = await replay(d, on, recording([OPEN]), { pollMs: 1 });
        expect(asked).toContain("off");
        const sent = sap.acts.map((a) => (a.do === "key" ? `key ${String(a.key)}` : `${a.do} ${String(a.id ?? a.app)}`));
        if (writes) {
          expect(r.passed).toBe(false);
          expect(r.aborted).toStartWith('popup "Notice" is open, and the replay could not close it: refused: ');
          expect(r.aborted).toContain("it may write (posts the draft), and the replay start never sends such an action");
          expect(r.aborted).toEndWith(". Close it in SAP, then run the replay again");
          expect(sent).toEqual(what === "Escape" ? [] : ["key Escape"]);
          expect(sap.dialog?.title).toBe("Notice");
        } else {
          expect(r.passed).toBe(true);
          expect(sent.slice(0, what === "Escape" ? 1 : 2)).toEqual(what === "Escape" ? ["key Escape"] : ["key Escape", "press __mbox-btn-1"]);
        }
      });

  test("a failed replay closes its popup and leaves for the home page; with leaveOnFailure false it stays", async () => {
    const t = recording([OPEN, FILTER, step({ do: "press", id: "nothing-there" })]);
    const sap = new FakeFiori();
    await replay(sap.driver(), off, t, { pollMs: 1 });
    expect(sap.page).toBe("home");
    const stays = new FakeFiori();
    await replay(stays.driver(), off, t, { pollMs: 1, leaveOnFailure: false });
    expect(stays.page).toBe("list");
  });

  test("a resumed run starts nothing fresh", async () => {
    const sap = new FakeFiori();
    sap.page = "list";
    await replay(sap.driver(), off, recording([OPEN, FILTER]), { pollMs: 1, from: 2 });
    expect(sap.acts.some((a) => a.do === "open")).toBe(false);
  });

  test("unsaved input is not dropped: nothing is opened, the app is not left, and the first step says why", async () => {
    const sap = new FakeFiori();
    Object.assign(sap, { page: "list", dirty: true });
    const r = await replay(sap.driver(), off, recording([OPEN, FILTER]), { pollMs: 1 });
    expect([r.passed, r.steps.map((s) => s.outcome), r.steps[0]?.failures]).toEqual([false, ["fail", "skipped"], ["the page holds unsaved input"]]);
    expect([sap.page, sap.acts.length]).toEqual(["list", 1]);
    const r2 = await replay(sap.driver(), off, { ...recording([FILTER]), start: { transaction: "Order-manage" } }, { pollMs: 1 });
    expect([r2.aborted, r2.steps]).toEqual(["could not start: the page holds unsaved input", []]);
  });

  test("without open first, a tab inside the app stays where it is, and the result says so", async () => {
    const sap = new FakeFiori();
    sap.page = "object";
    const items = step({ do: "select", id: "Items" });
    const r = await replay(sap.driver(), off, recording([items]), { pollMs: 1 });
    expect([r.passed, sap.acts.map((a) => a.do), r.before]).toEqual([true, ["select"], ["the recording does not begin with open, and the tab is inside #Order-manage already: it ran from the screen as it was"]]);
    // The parameters of an address are not recorded either; the state the launchpad keeps for a list is its first page.
    for (const [address, opens] of [["#Order-manage?Order=7000", 0], ["#Order-manage&/?sap-iapp-state=TAS1", 1], ["#Order-manage", 1]] as const) {
      const at = new FakeFiori();
      at.page = "list";
      const view = at.view.bind(at);
      at.view = () => view().replace("#Order-manage&/", address);
      await replay(at.driver(), off, recording([FILTER]), { pollMs: 1 });
      expect([address, at.acts.filter((a) => a.do === "open").length]).toEqual([address, opens]);
    }
  });

  test("a launchpad page is never opened by its name alone", async () => {
    const sap = new FakeFiori();
    sap.page = "list";
    const t = recording([FILTER], "Launchpad-openFLPPage");
    const r = await replay(sap.driver(), off, t, { pollMs: 1 });
    expect([r.passed, sap.acts.map((a) => a.do), r.before?.length]).toEqual([true, ["set"], 1]);
    expect(hints(t).join(" ")).toContain("it runs from the screen as it is");
    expect(hints(recording([FILTER])).join(" ")).toContain("The replay opens #Order-manage at its first page");
    expect(hints(recording([OPEN])).join(" ")).not.toContain("does not start with");
  });

  test("without open first, the app's first page must be the recorded one, numbers aside", async () => {
    const from = (title: string): SapTest => ({ ...recording([FILTER]), start: { transaction: "Order-manage", title } });
    const sap = new FakeFiori();
    const r = await replay(sap.driver(), off, from("Test Order 7000"), { pollMs: 1 });
    expect(r.aborted).toContain('opening #Order-manage led to Order-manage "Manage Test Orders", but the recording started on "Test Order 7000"');
    expect(sap.acts.map((a) => a.do)).toEqual(["open"]);
    const loose = await replay(new FakeFiori().driver(), off, from("Test Order 7000"), { pollMs: 1, screens: "loose" });
    expect([loose.passed, loose.before?.length]).toEqual([true, 1]);
    const counted = new FakeFiori();
    const view = counted.view.bind(counted);
    counted.view = () => view().replace("Manage Test Orders", "Manage Test Orders (4)");
    expect((await replay(counted.driver(), off, from("Manage Test Orders (3)"), { pollMs: 1 })).passed).toBe(true);
  });

  test("a first open that writes is sent once with writes on, and its failure says it may have written", async () => {
    const t = recording([step({ do: "open", app: "#Order-manage?preferredMode=create" }, { risk: "commit" })]);
    const sap = new FakeFiori();
    const r = await replay(sap.driver(), on, t, { pollMs: 1 });
    expect([r.passed, r.steps[0]?.mayHaveWritten, sap.acts.length, sap.acts[0]?.fresh]).toEqual([true, true, 1, true]);
    const slow = new FakeFiori();
    const d = slow.driver();
    let sent = 0;
    d.act = async () => {
      sent++;
      throw new Error("timeout after sending");
    };
    const f = await replay(d, on, t, { pollMs: 1 });
    expect([sent, f.aborted, f.steps[0]?.mayHaveWritten, f.steps[0]?.failures]).toEqual([1, undefined, true, ["timeout after sending"]]);
    expect(replayFailureContext("t.saptest.json", t, f, "on").next[0]).toContain("Step 1 may have written to SAP");
    // Writes off: nothing sent.
    const none = new FakeFiori();
    expect([(await replay(none.driver(), off, t, { pollMs: 1 })).passed, none.acts]).toEqual([false, []]);
  });

  test("the fresh mark keeps the Web Dynpro application judged with an open's name", () => {
    const a = asJudged(normalizeAction({ do: "open", app: "ZAPP" }), { risk: "navigate", reason: "t", orApp: "#Shell-startWDA?x" } as Assessment);
    expect([orAppOf(asFresh(a)), isFresh(asFresh(a)), isFresh(a)]).toEqual(["#Shell-startWDA?x", true, false]);
  });

  // Two ways, for each action the start sends (AGENTS.md): refused as from sap_act, and run where the guard lets it.
  const start = (app: string) => recording([step({ do: "open", app })]);
  test("guard: a start address with a function code, or edit mode, is refused with writes off, nothing sent", async () => {
    for (const app of ["#Shell-startGUI?sap-ui2-tcode=VA02&DYNP_OKCOD%45=SICH", "#Order-manage?preferredMode=create"]) {
      const sap = new FakeFiori();
      const r = await replay(sap.driver(), off, start(app), { pollMs: 1 });
      expect([app, r.passed, sap.acts]).toEqual([app, false, []]);
      expect(r.steps[0]).toMatchObject({ outcome: "fail", phase: "refused" });
    }
  });
  test("guard: the transaction lists judge the start as any open", async () => {
    const block = policyFromEnv({ SAP_BLOCK_TCODES: "Order-manage" });
    const sap = new FakeFiori();
    const r = await replay(sap.driver(), block, start("#Order-manage"), { pollMs: 1 });
    expect([sap.acts, r.steps[0]?.failures[0]]).toEqual([[], expect.stringContaining("SAP_BLOCK_TCODES")]);
    // No step of its own opens the app: the start is what is refused.
    const r2 = await replay(sap.driver(), block, recording([FILTER]), { pollMs: 1 });
    expect([sap.acts, r2.aborted]).toEqual([[], expect.stringContaining("SAP_BLOCK_TCODES")]);
    expect((await replay(new FakeFiori().driver(), policyFromEnv({ SAP_BLOCK_TCODES: "Other-manage" }), start("#Order-manage"), { pollMs: 1 })).passed).toBe(true);
  });
  test("guard: a popup's button that may write is never pressed to start, with writes on either", async () => {
    for (const policy of [off, on]) {
      const sap = new FakeFiori();
      Object.assign(sap, { page: "list", dialog: { title: "Post?", text: "Post the document?", escape: false } });
      const view = sap.view.bind(sap);
      sap.view = () => view().replace('text="Close"', 'text="Post"');
      const r = await replay(sap.driver(), policy, recording([OPEN]), { pollMs: 1 });
      expect(r.aborted).toContain('a popup is open and the replay could not close it: "Post?"');
      expect(sap.acts.map((a) => a.do)).toEqual(["key"]);
    }
  });
  test("guard: a recorded Save is PREPARED with writes off and sent with writes on", async () => {
    const save = step({ do: "press", id: "StandardAction::Save" }, { risk: "commit" });
    const sap = new FakeFiori();
    const r = await replay(sap.driver(), off, recording([OPEN, FILTER, GO, save]), { pollMs: 1 });
    expect([r.passed, r.prepared?.step, sap.acts.some((a) => String(a.id).endsWith("Save")), sap.page]).toEqual([false, 4, false, "object"]);
    const w = new FakeFiori();
    expect([(await replay(w.driver(), on, recording([OPEN, FILTER, GO, save]), { pollMs: 1 })).passed, w.toast]).toEqual([true, "Order saved"]);
  });
  test("guard: an agent cannot ask for the fresh start: only the replay's own mark counts", () => {
    for (const extra of [{ fresh: true }, { isFresh: true }]) {
      let a: Action | undefined;
      try {
        a = normalizeAction({ do: "open", app: "#Order-manage", ...extra });
      } catch {
        continue;
      }
      expect(isFresh(a)).toBe(false);
    }
  });

  test("B9: SAP Companion's tour stops the start, with what to do", async () => {
    const sap = new FakeFiori();
    sap.tour = true;
    const r = await replay(sap.driver(), off, recording([OPEN]), { pollMs: 1 });
    expect(r.aborted).toContain("Close it with its own Close button");
    expect(sap.acts).toEqual([]);
  });
});

describe("the SDK on a native Fiori page (B8)", () => {
  test("field, button, popup and status", async () => {
    const app = new FakeFiori();
    app.page = "list";
    app.tokens = ["7000"];
    await using sap = await connect({ surfaces: [app], write: "off" });
    expect(await sap.field("Order-inner").value()).toBe("=7000");
    expect(await sap.button("Go").exists()).toBe(true);
    expect(await sap.button("Post").exists()).toBe(false);
    expect(await sap.popup()).toBeUndefined();
    await sap.set("Order-inner", "7000");
    expect(await sap.status().text()).toBe('Order: Value "7000" already exists');
    await sap.button("Go").press();
    expect(await sap.popup()).toEqual({ title: "Error", text: "You have entered inconsistent data." });
    expect(await sap.status().type()).toBe("E");
    // Never answered by itself: it is no SAP GUI information popup.
    expect(await sap.dismissInfo()).toBe(false);
    await sap.button("Close").press();
    expect(await sap.popup()).toBeUndefined();
    Object.assign(app, { page: "object", invalid: "" });
    // A menu button and the button it renders are one.
    expect(await sap.button("Create").exists()).toBe(true);
    // The guard judges a button found by its label as any press.
    await expect(sap.button("Save").press()).rejects.toThrow("writes are off");
    expect(app.toast).toBe("");
  });

  test("checks on the title and the transaction read the page", () => {
    const app = new FakeFiori();
    app.page = "object";
    const s = parseScreen(app.view());
    expect(evaluate(s, { check: "title", op: "contains", value: "7000" }, {}).ok).toBe(true);
  });
});
