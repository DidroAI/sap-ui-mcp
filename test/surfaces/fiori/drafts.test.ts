/**
 * SAP-164: a Fiori draft saves each change on the server. With writes off, typing into a draft this session did
 * not open (the user's own, found on screen or reached from a list) and discarding it are refused with a hand-over;
 * a draft the user opened at the session's hand-over of Edit is the session's to fill in. Reading and moving still
 * run on a draft; with writes on nothing is refused. A draft page says so on the view, with its Discard Draft button,
 * and leaving it says the draft stays (the live test of 2026-11-23 on S/4 2025, F1).
 */
import { afterAll, describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { decide, policyFromEnv } from "../../../src/guard/guard.js";
import { appAt } from "../../../src/surfaces/fiori/driver.js";
import { assessAction, draftChange } from "../../../src/surfaces/fiori/risk.js";
import { createServer } from "../../../src/mcp/server.js";
import { surfaceOf } from "../../contract/contract.js";
import { type FioriPlace, openFiori } from "../../contract/methods/fiori.js";
import { ORDER_EN } from "../../contract/scenario.js";
import { FakeControl, installPage, removePage } from "../../helpers/fiori-fixtures.js";
import { draftKey, draftParts, leftDraftNote } from "../../../src/surfaces/fiori/drafts.js";
import type { ControlFacts } from "../../../src/surfaces/fiori/page/types.js";
import { ui5Control } from "../../../src/surfaces/fiori/page/control.js";
import { ui5Draft } from "../../../src/surfaces/fiori/page/draft.js";
import { ui5Look } from "../../../src/surfaces/fiori/page/look.js";

const input = (more: Partial<ControlFacts> = {}): ControlFacts => ({ type: "sap.m.Input", id: "so::Obj--reference", text: "Cust. Reference", field: true, ...more });
const button = (id: string, text: string, more: Partial<ControlFacts> = {}): ControlFacts => ({ type: "sap.m.Button", id, text, handlers: ["onPress"], ...more });

describe("draftChange: what changes the draft on screen", () => {
  test("typing, ticking or picking into a field of the page, and its Delete or Backspace", () => {
    expect(draftChange({ do: "set", id: "reference", value: "PO-1" }, input())).toContain('input "Cust. Reference"');
    expect(draftChange({ do: "fill", id: "reference", value: "PO-1" }, input())).toBeDefined();
    expect(draftChange({ do: "check", id: "x" }, { type: "sap.m.CheckBox", id: "so::Obj--blocked", text: "Blocked", field: true })).toBeDefined();
    expect(draftChange({ do: "combo", id: "x", value: "A" }, { type: "sap.m.Select", id: "so::Obj--incoterms", text: "Incoterms", field: true })).toBeDefined();
    expect(draftChange({ do: "press", id: "x" }, { type: "sap.m.CheckBox", id: "so::Obj--blocked", text: "Blocked", field: true })).toBeDefined();
    // A value picked from a value help goes into the draft's field.
    expect(draftChange({ do: "select", id: "x" }, { type: "sap.m.ColumnListItem", id: "vh--row-0", text: "EXW", inValueHelp: true })).toBeDefined();
    expect(draftChange({ do: "key", key: "Delete" }, undefined, { focused: input() })).toBeDefined();
    expect(draftChange({ do: "key", key: "Backspace" }, undefined, { focused: input() })).toBeDefined();
    // The popover of a V4 dropdown or typeahead (sap.ui.mdc): its entries pick the value too.
    const popover = { type: "sap.m.Popover", title: "", text: "" };
    expect(draftChange({ do: "press", id: "x" }, { type: "sap.m.StandardListItem", id: "vh--item-0", text: "EXW", inValueHelp: true, dialog: popover })).toContain("its value goes into a field");
    expect(draftChange({ do: "press", id: "x" }, { type: "sap.m.ColumnListItem", id: "vh--row-0", text: "EXW", inValueHelp: true, dialog: popover })).toBeDefined();
    // The OK of a value help dialog puts the values picked into the field.
    const vhd = { type: "sap.m.Dialog", kind: "sap.ui.comp.valuehelpdialog.ValueHelpDialog", title: "Incoterms", text: "" };
    expect(draftChange({ do: "press", id: "x" }, button("vh--ok", "OK", { inValueHelp: true, dialog: vhd }))).toContain("puts the values picked");
    // Removing a token from an editable field on the page changes the draft (including via Enter/Space).
    const tokenIcon: ControlFacts = { type: "sap.ui.core.Icon", id: "so::Obj--tags-token0-icon", text: "Remove", tokenOfField: true };
    expect(draftChange({ do: "press", id: tokenIcon.id }, tokenIcon)).toContain("removes a token from a field");
    expect(draftChange({ do: "click", id: tokenIcon.id }, tokenIcon)).toContain("removes a token from a field");
    expect(draftChange({ do: "key", key: "Enter" }, undefined, { focused: tokenIcon })).toContain("removes a token from a field");
    expect(draftChange({ do: "key", key: "Space" }, undefined, { focused: tokenIcon })).toContain("removes a token from a field");
  });
  test("keys that change the focused field: Space, arrows, page keys, Enter; Enter on a value help's OK", () => {
    const checkbox: ControlFacts = { type: "sap.m.CheckBox", id: "so::Obj--blocked", text: "Blocked", field: true };
    const select: ControlFacts = { type: "sap.m.Select", id: "so::Obj--incoterms", text: "Incoterms", field: true };
    const date: ControlFacts = { type: "sap.m.DatePicker", id: "so::Obj--date", text: "Date", field: true };
    expect(draftChange({ do: "key", key: "Space" }, undefined, { focused: checkbox })).toContain("Space");
    expect(draftChange({ do: "key", key: "Space" }, undefined, { focused: { ...checkbox, type: "sap.m.Switch" } })).toBeDefined();
    for (const key of ["ArrowDown", "ArrowUp", "Enter", "Home"]) expect(draftChange({ do: "key", key }, undefined, { focused: select })).toBeDefined();
    for (const key of ["PageUp", "PageDown"]) expect(draftChange({ do: "key", key }, undefined, { focused: date })).toBeDefined();
    // Focus in another frame's field counts too.
    expect(draftChange({ do: "key", key: "ArrowDown" }, undefined, { focused: undefined, alsoFocused: [select] })).toBeDefined();
    const vhd = { type: "sap.m.Dialog", kind: "sap.ui.comp.valuehelpdialog.ValueHelpDialog", title: "Incoterms", text: "" };
    expect(draftChange({ do: "key", key: "Enter" }, undefined, { dialogDefault: button("vh--ok", "OK", { inValueHelp: true, dialog: vhd }) })).toContain("puts the values picked");
    // Tab, F4 and Escape leave the value as it is.
    for (const key of ["Tab", "Shift+Tab", "F4", "Escape"]) expect(draftChange({ do: "key", key }, undefined, { focused: select })).toBeUndefined();
  });
  test("Discard Draft and Cancel of a draft, by id, and the Discard of its question", () => {
    expect(draftChange({ do: "press", id: "discard" }, button("so::Obj--discard", "Discard Draft"))).toContain("deletes a draft");
    expect(draftChange({ do: "press", id: "x" }, button("fe::FooterBar::StandardAction::Cancel", "Cancel"))).toContain("deletes a draft");
    const popover = { type: "sap.m.Popover", title: "", text: "Discard all changes? Discard", openedBy: "fe::FooterBar::StandardAction::Cancel", buttonCount: 1 };
    expect(draftChange({ do: "press", id: "x" }, button("__button3", "Discard", { dialog: popover }))).toContain("deletes a draft");
  });
  test("what reads or moves leaves the draft as it is", () => {
    // A search field, a filter bar's field, a value help's own search: they search, the draft is untouched.
    expect(draftChange({ do: "set", id: "x", value: "a" }, { type: "sap.m.SearchField", id: "so::Obj--items-search", text: "", field: true, search: true })).toBeUndefined();
    expect(draftChange({ do: "set", id: "x", value: "a" }, input({ inFilterBar: true }))).toBeUndefined();
    expect(draftChange({ do: "set", id: "x", value: "a" }, input({ inValueHelp: true }))).toBeUndefined();
    // A section, a row, a tab, the launchpad's back button, Tab, a scroll, value help opened: nothing typed.
    expect(draftChange({ do: "press", id: "x" }, { type: "sap.uxap.ObjectPageSection", id: "so::Obj--items-section", text: "Items" })).toBeUndefined();
    expect(draftChange({ do: "press", id: "x" }, { type: "sap.m.ColumnListItem", id: "so::Obj--items-row-0", text: "10" })).toBeUndefined();
    expect(draftChange({ do: "press", id: "x" }, button("backBtn", "Back"))).toBeUndefined();
    expect(draftChange({ do: "key", key: "Tab" }, undefined, { focused: input() })).toBeUndefined();
    expect(draftChange({ do: "key", key: "Delete" }, undefined, { focused: input({ inFilterBar: true }) })).toBeUndefined();
    expect(draftChange({ do: "scroll", id: "x" }, input())).toBeUndefined();
    expect(draftChange({ do: "f4", id: "x" }, input())).toBeUndefined();
    // Save is a write anyway (risk.ts RULES): not this rule's.
    expect(draftChange({ do: "press", id: "x" }, button("so::Obj--activate", "Save"))).toBeUndefined();
    // A dialog's own Cancel (a value help's) closes it.
    expect(draftChange({ do: "press", id: "x" }, button("vh--cancel", "Cancel", { dialog: { type: "sap.m.Dialog", title: "Select: Incoterms", text: "" } }))).toBeUndefined();
    // A value help's search button and tabs.
    const vhd = { type: "sap.m.Dialog", kind: "sap.ui.comp.valuehelpdialog.ValueHelpDialog", title: "Incoterms", text: "" };
    expect(draftChange({ do: "press", id: "x" }, button("vh--go", "Go", { inValueHelp: true, dialog: vhd }))).toBeUndefined();
    expect(draftChange({ do: "press", id: "x" }, { type: "sap.m.IconTabFilter", id: "vh--tab", text: "Define Conditions", inValueHelp: true, dialog: vhd })).toBeUndefined();
    // A press on an input or a dropdown focuses it or opens its list: nothing is chosen yet.
    expect(draftChange({ do: "press", id: "x" }, input())).toBeUndefined();
    expect(draftChange({ do: "press", id: "x" }, { type: "sap.m.Select", id: "so::Obj--incoterms", text: "Incoterms", field: true })).toBeUndefined();
    // The table settings, sort and filter dialogs over a draft page change the view, not the draft.
    const p13n = { type: "sap.m.Dialog", kind: "sap.m.p13n.Popup", title: "Columns", text: "" };
    expect(draftChange({ do: "check", id: "x" }, { type: "sap.m.CheckBox", id: "p13n--net", text: "Net Value", field: true, dialog: p13n })).toBeUndefined();
    expect(draftChange({ do: "set", id: "x", value: "net" }, input({ dialog: p13n }))).toBeUndefined();
    const vsd = { type: "sap.m.Dialog", kind: "sap.m.ViewSettingsDialog", title: "Sort", text: "" };
    expect(draftChange({ do: "combo", id: "x", value: "A" }, { type: "sap.m.Select", id: "vsd--by", text: "Sort By", field: true, dialog: vsd })).toBeUndefined();
    // Token delete icons inside a filter bar, value help, or settings dialog leave the draft untouched.
    const tokenIcon: ControlFacts = { type: "sap.ui.core.Icon", id: "fb--token0-icon", text: "Remove", tokenOfField: true };
    expect(draftChange({ do: "press", id: tokenIcon.id }, { ...tokenIcon, inFilterBar: true })).toBeUndefined();
    expect(draftChange({ do: "press", id: tokenIcon.id }, { ...tokenIcon, inValueHelp: true })).toBeUndefined();
    expect(draftChange({ do: "press", id: tokenIcon.id }, { ...tokenIcon, dialog: p13n })).toBeUndefined();
  });
});

describe("appAt: the app a frame shows", () => {
  test("its launchpad intent, else its address (an app run on its own)", () => {
    expect(appAt("https://h/sap/bc/ui2/flp?sap-client=100#SalesOrder-manage&/SalesOrder('1')")).toBe("#SalesOrder-manage");
    const own = "https://h/sap/bc/ui5_ui5/sap/x/index.html";
    expect(appAt(`${own}?sap-client=100#/C_SalesOrder(SalesOrder='1',IsActiveEntity=false)`)).toBe(own);
    expect(appAt(`${own}#/C_SalesOrder(SalesOrder='1',IsActiveEntity=true)`)).toBe(own);
  });
});

describe("draftKey: one draft, whatever page of it", () => {
  test("the address up to the draft's key; its items' pages are the same draft", () => {
    const head = "#SalesOrder-manage&/SalesOrder(SalesOrder='4711',DraftUUID=guid'0a1b2c3d-0000-0000-0000-000000000001',IsActiveEntity=false)";
    expect(draftKey(head)).toBe(head);
    expect(draftKey(`${head}/to_Item(SalesOrder='4711',SalesOrderItem='10',IsActiveEntity=false)`)).toBe(head);
    expect(draftKey(`${head}?sap-iapp-state=ABC`)).toBe(head);
    const v4 = "#PurchaseOrder-manage&/PurchaseOrder(PurchaseOrder='4500000509',IsActiveEntity=false)";
    expect(draftKey(`${v4}/_Item(PurchaseOrder='4500000509',PurchaseOrderItem='10',IsActiveEntity=false)`)).toBe(v4);
    expect(draftKey("#SalesOrder-manage&/SalesOrder(SalesOrder='4712',IsActiveEntity=false)")).not.toBe(draftKey(v4));
  });
});

/** sap_act and sap_look on the fake Fiori order (test/contract/methods/fiori.ts), through the guard. */
async function on(at: FioriPlace, write: "on" | "off", quiet = false) {
  const o = await openFiori(ORDER_EN, at);
  if (quiet) {
    o.world.quiet = true;
    o.world.draw();
  }
  const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: write }), surfaces: [surfaceOf("fiori", o)] });
  const client = new Client({ name: "t", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown>) => {
    const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text?: string }[] };
    return { error: r.isError === true, text: r.content.map((c) => c.text ?? "").join("\n") };
  };
  const act = (args: Record<string, unknown>) => call("sap_act", args);
  /** The user presses the object page's Edit in their tab: the draft of the order opens. */
  const userEdits = () => {
    o.world.place = "draft";
    o.world.draw();
  };
  return { o, act, look: () => call("sap_look", {}), userEdits };
}

const TYPE = { do: "set", id: "reference", value: "PO-1" };

describe("writes off: a draft the session did not open (SAP-164)", () => {
  test("typing into it is refused with a hand-over naming the field; nothing is typed", async () => {
    const { o, act } = await on("draft", "off");
    const r = await act(TYPE);
    expect(r.error).toBe(true);
    expect(r.text).toContain("writes are off");
    expect(r.text).toContain("a draft this session did not open");
    // The field by its label, as the view shows it (SAP-201), and its id for the agent.
    expect(r.text).toContain('ask the user to fill in "Cust. Reference" (reference) with "PO-1" in their SAP tab');
    expect(o.sent()).toEqual([]);
  });
  test("Discard Draft is refused: it would delete the user's draft", async () => {
    const { o, act } = await on("draft", "off");
    const r = await act({ do: "press", id: "discard" });
    expect(r.error).toBe(true);
    expect(r.text).toContain("deletes a draft this session did not open");
    expect(r.text).toContain('"Discard Draft"');
    expect(o.sent()).toEqual([]);
    expect(o.world.place).toBe("draft");
  });
  test("reading and moving on it still run (two-way)", async () => {
    const { o, act, look } = await on("draft", "off");
    const seen = await look();
    expect(seen.error).toBe(false);
    expect(seen.text).toContain("DRAFT this page is a draft");
    const tab = await act({ do: "key", key: "Tab" });
    expect(tab.error).toBe(false);
    expect(o.sent()).toContain("key Tab");
    // Save stays a write as before.
    expect((await act({ do: "press", id: "activate" })).error).toBe(true);
  });
  test("a page that does not say whether it is a draft is not known to hold none: typing is refused, and runs once it says", async () => {
    const { o, act } = await on("object", "off");
    const base = o.world.run.bind(o.world);
    let silent = true;
    o.world.run = (fn, arg) => {
      if (fn.name === "ui5Draft" && silent) throw new Error("Execution context was destroyed");
      return base(fn, arg);
    };
    const r = await act({ do: "set", id: "soldTo", value: "1001" });
    expect(r.error).toBe(true);
    expect(r.text).toContain("did not say whether the page is a draft");
    // Not a hand-over: nothing is known to be a draft, and the agent sends the step again.
    expect(r.text).not.toContain("writes are off");
    expect(r.text).toContain("Look, then send the step again");
    silent = false;
    // The order's display page: no draft, so not refused (the field is read-only there).
    const again = await act({ do: "set", id: "soldTo", value: "1001" });
    expect(again.text).not.toContain("writes are off");
  });
  test("with writes on, typing into it and Discard run as before", async () => {
    const { o, act } = await on("draft", "on");
    expect((await act(TYPE)).error).toBe(false);
    expect(o.sent()).toContain("fill so::Obj--reference PO-1");
    expect((await act({ do: "press", id: "discard" })).error).toBe(false);
    expect(o.world.place).toBe("object");
  });
});

describe("writes off: a draft the user opened at the session's hand-over", () => {
  test("Edit is handed over; once the user pressed it, typing and Discard Draft run", async () => {
    const { o, act, userEdits } = await on("object", "off");
    const edit = await act({ do: "press", id: "edit" });
    expect(edit.error).toBe(true);
    expect(edit.text).toContain("ask the user to press");
    userEdits();
    const typed = await act(TYPE);
    expect([typed.error, typed.text]).toEqual([false, expect.any(String)]);
    expect(o.sent()).toContain("fill so::Obj--reference PO-1");
    // Still the session's draft on the next step, and its own Discard Draft releases it.
    expect((await act({ do: "set", id: "soldTo", value: "1001" })).error).toBe(false);
    expect((await act({ do: "press", id: "discard" })).error).toBe(false);
    expect(o.world.place).toBe("object");
  });
  test("a draft reached by the session's own step after the hand-over is not the user's answer to it", async () => {
    const { o, act, userEdits } = await on("object", "off");
    expect((await act({ do: "press", id: "edit" })).error).toBe(true);
    // The session moves on by itself (Enter runs: it may open another object or its draft).
    expect((await act({ do: "key", key: "Enter" })).error).toBe(false);
    userEdits();
    const r = await act(TYPE);
    expect(r.error).toBe(true);
    expect(r.text).toContain("a draft this session did not open");
    expect(o.sent()).not.toContain("fill so::Obj--reference PO-1");
  });
});

describe("writes off: the hand-over is not ended by moving on a draft the user opened for it", () => {
  for (const step of [{ do: "key", key: "Enter" }, { do: "key", key: "Escape" }, { do: "press", id: "soldTo" }]) {
    test(`Edit handed over, user edits, ${JSON.stringify(step)}: typing runs; a foreign draft is still refused`, async () => {
      const { o, act, userEdits } = await on("object", "off");
      expect((await act({ do: "press", id: "edit" })).error).toBe(true);
      userEdits();
      expect((await act(step)).error).toBe(false);
      const typed = await act(TYPE);
      expect(typed.error).toBe(false);
      expect(o.sent()).toContain("fill so::Obj--reference PO-1");
    });
  }
  test("a draft found on screen in another session stays the user's after the same steps", async () => {
    const { act } = await on("draft", "off");
    expect((await act({ do: "key", key: "Escape" })).error).toBe(false);
    expect((await act(TYPE)).error).toBe(true);
  });
  test("an Edit refused on the user's own draft is no hand-over, also when editing is not known", async () => {
    const { o, act } = await on("draft", "off");
    const base = o.world.run.bind(o.world);
    // The page does not say whether a document is open for change (ui5Editing unanswered).
    o.world.run = (fn, arg) => {
      if (fn.name === "ui5Editing") throw new Error("busy");
      return base(fn, arg);
    };
    const draw = o.world.draw.bind(o.world);
    o.world.draw = () => {
      draw();
      o.world.controls.push(new FakeControl({ type: "sap.m.Button", id: "so::Obj--edit", isA: ["sap.m.Button"], props: { text: "Edit", enabled: true }, handlers: { press: ["onPress"] } }));
    };
    o.world.draw();
    expect((await act({ do: "press", id: "edit" })).error).toBe(true);
    const r = await act(TYPE);
    expect(r.error).toBe(true);
    expect(r.text).toContain("a draft this session did not open");
    expect(o.sent()).not.toContain("fill so::Obj--reference PO-1");
  });
});

describe("ui5Draft: a draft the page shows no sign of, known by its fields' binding (SAP-189)", () => {
  const field = (path: string | undefined, editable = true, active?: boolean) =>
    new FakeControl({
      type: "sap.m.Input",
      id: "app--ref",
      isA: ["sap.m.InputBase"],
      props: { value: "", editable },
      methods: path === undefined ? {} : { getBindingContext: (() => ({ getPath: () => path, getProperty: (p: string) => (p === "IsActiveEntity" ? active : undefined) })) as never },
    });
  const read = (c: FakeControl) => {
    installPage([c], { hash: "#Order-manage&/Order('1')" });
    try {
      return ui5Draft();
    } finally {
      removePage();
    }
  };
  test("a field open for input bound to a draft: by its path's draft key, or by IsActiveEntity false (V4, a new draft)", () => {
    expect(read(field("/C_Order(Order='1',IsActiveEntity=false)"))?.bound).toEqual([{ path: "/C_Order(Order='1',IsActiveEntity=false)", ids: [], own: false }]);
    expect(read(field("/C_Order(Order='1',DraftUUID=guid'0a1b2c3d-0000-0000-0000-000000000001',IsActiveEntity=false)/to_Item('10')"))).not.toBeNull();
    expect(read(field("/Order($uid=id-1)", true, false))?.bound?.[0]?.path).toBe("/Order($uid=id-1)");
  });
  test("not a draft (two-way): an active entity, a field closed for input, a field with no binding", () => {
    expect(read(field("/C_Order(Order='1',IsActiveEntity=true)", true, true))).toBeNull();
    expect(read(field("/C_Order(Order='1',DraftUUID=guid'00000000-0000-0000-0000-000000000000',IsActiveEntity=true)"))).toBeNull();
    expect(read(field("/C_Order(Order='1',IsActiveEntity=false)", false))).toBeNull();
    expect(read(field(undefined))).toBeNull();
    // A list's selection box on its row of a draft (the list report's "Draft" row): the list is no draft.
    const box = new FakeControl({
      type: "sap.m.CheckBox",
      id: "app--list-row-0-selectMulti",
      props: { editable: true },
      methods: { getBindingContext: (() => ({ getPath: () => "/C_Order(Order='1',IsActiveEntity=false)" })) as never },
    });
    expect(read(box)).toBeNull();
  });
  test("a V4 field (sap.ui.mdc) open for input by its edit mode", () => {
    const mdc = new FakeControl({
      type: "sap.ui.mdc.Field",
      id: "app--ref",
      methods: { getEditMode: (() => "Editable") as never, getBindingContext: (() => ({ getPath: () => "/Order(Order='1',IsActiveEntity=false)" })) as never },
    });
    expect(read(mdc)).not.toBeNull();
    mdc.getEditMode = () => "Display";
    expect(read(mdc)).toBeNull();
  });
});

describe("writes off: a draft the page shows no sign of (no draft key in the address, no Discard Draft) (SAP-189)", () => {
  test("typing into it is refused with a hand-over; nothing is typed", async () => {
    const { o, act } = await on("draft", "off", true);
    expect(o.world.hash).not.toContain("IsActiveEntity");
    const r = await act(TYPE);
    expect(r.error).toBe(true);
    expect(r.text).toContain("a draft this session did not open");
    expect(r.text).toContain('ask the user to fill in "Cust. Reference" (reference) with "PO-1" in their SAP tab');
    expect(o.sent()).toEqual([]);
  });
  test("reading and moving on it still run; with writes on, typing runs (two-way)", async () => {
    const off = await on("draft", "off", true);
    expect((await off.look()).error).toBe(false);
    expect((await off.act({ do: "key", key: "Tab" })).error).toBe(false);
    const w = await on("draft", "on", true);
    expect((await w.act(TYPE)).error).toBe(false);
    expect(w.o.sent()).toContain("fill so::Obj--reference PO-1");
  });
  test("the draft the user opened at the session's hand-over of Edit is the session's: typing runs, on the next step too", async () => {
    const { o, act, userEdits } = await on("object", "off", true);
    expect((await act({ do: "press", id: "edit" })).error).toBe(true);
    userEdits();
    expect((await act(TYPE)).error).toBe(false);
    expect((await act({ do: "set", id: "soldTo", value: "1001" })).error).toBe(false);
    expect(o.sent()).toContain("fill so::Obj--reference PO-1");
  });
});

/** A field binding context as UI5 gives it: its path (which may change, as a V4 new draft's does) and its entity. */
function context(path: string, object: Record<string, unknown> = {}) {
  const c = { path, getPath: () => c.path, getObject: () => ({ IsActiveEntity: !/IsActiveEntity=false|\$uid=/.test(c.path), ...object }), getProperty: (p: string) => c.getObject()[p as "IsActiveEntity"] };
  return c;
}
const HEAD = "/C_Order(Order='4711',DraftUUID=guid'0a1b2c3d-0000-0000-0000-000000000001',IsActiveEntity=false)";
const ITEM = "/C_OrderItem(Order='4711',Item='10',DraftUUID=guid'0a1b2c3d-0000-0000-0000-0000000000aa',IsActiveEntity=false)";
const OTHER = "/C_Order(Order='4712',DraftUUID=guid'0a1b2c3d-0000-0000-0000-000000000002',IsActiveEntity=false)";

describe("writes off: the session's own draft known by its fields' binding stays its own, whatever field shows it (SAP-189)", () => {
  /** The quiet draft's open fields, bound to these contexts in turn (one per field, the last one again for the rest). */
  const bind = (o: Awaited<ReturnType<typeof openFiori>>, ...ctx: unknown[]) => {
    let i = 0;
    for (const c of o.world.controls)
      if (typeof c.getBindingContext === "function") {
        const mine = ctx[Math.min(i++, ctx.length - 1)];
        c.getBindingContext = (() => mine) as never;
      }
  };
  async function claimed(first: unknown[]) {
    const s = await on("object", "off", true);
    expect((await s.act({ do: "press", id: "edit" })).error).toBe(true);
    s.userEdits();
    bind(s.o, ...first);
    expect((await s.act(TYPE)).error).toBe(false);
    return s;
  }
  test("an item page of it (header fields hidden): by the item's parent draft id; another draft's item is refused (two-way)", async () => {
    const { o, act } = await claimed([context(HEAD)]);
    bind(o, context(ITEM, { DraftUUID: "0a1b2c3d-0000-0000-0000-0000000000aa", ParentDraftUUID: "0A1B2C3D-0000-0000-0000-000000000001" }));
    expect((await act(TYPE)).error).toBe(false);
    bind(o, context(ITEM.replace("4711", "4712").replace("aa'", "bb'"), { ParentDraftUUID: "0a1b2c3d-0000-0000-0000-000000000002" }));
    const r = await act(TYPE);
    expect([r.error, r.text]).toEqual([true, expect.stringContaining("a draft this session did not open")]);
  });
  test("an item page of it, its items shown open on the page it was claimed on: by the item's path", async () => {
    const { o, act } = await claimed([context(HEAD), context(ITEM)]);
    bind(o, context(ITEM));
    expect((await act(TYPE)).error).toBe(false);
  });
  test("an item with no parent id, never shown with its header, is refused (it is not known to be the same draft)", async () => {
    const { o, act } = await claimed([context(HEAD)]);
    bind(o, context(ITEM));
    expect((await act(TYPE)).error).toBe(true);
  });
  test("a V4 new draft whose path changes once saved ($uid to its key): the page's mark on its context keeps it", async () => {
    const ctx = context("/Order($uid=id-1-42)");
    const { o, act } = await claimed([ctx]);
    ctx.path = "/Order(ID=7,IsActiveEntity=false)";
    expect((await act(TYPE)).error).toBe(false);
    // Another new draft, not marked and with a path never claimed (two-way): refused.
    bind(o, context("/Order(ID=8,IsActiveEntity=false)"));
    expect((await act(TYPE)).error).toBe(true);
  });
  test("a page with the session's draft and another draft open for input is refused (two-way)", async () => {
    const { o, act } = await claimed([context(HEAD)]);
    bind(o, context(HEAD), context(OTHER));
    expect((await act(TYPE)).error).toBe(true);
    bind(o, context(HEAD));
    expect((await act(TYPE)).error).toBe(false);
  });
});

/**
 * SAP-213, live on S/4 (2026-12-20): a value help opened from the list's filter bar sits in the filter bar's control
 * tree, also when it opens as a dialog: V2 (ValueHelpDialog under its SFBMultiInput, under the SmartFilterBar) and V4
 * (sap.ui.mdc.valuehelp.Dialog under its ValueHelp, a dependent of the FilterBar). A pick from it filters the list,
 * so it runs beside a draft the session did not open, as in a flexible column layout. The value help of a field of
 * the draft (Manage Purchase Orders' Supplier, a V2 smart field) sits under that field: a pick from it is refused.
 */
describe("writes off: a value help beside a draft the session did not open (SAP-213)", () => {
  /** A value-help dialog with one row, under `parents` (outermost first), its ids as the live pages gave them. */
  function valueHelp(kind: "v2-filter" | "v4-filter" | "v2-field") {
    const chain: FakeControl[] = [];
    const add = (type: string, id: string, isA: string[] = [], more: Partial<ConstructorParameters<typeof FakeControl>[0]> = {}) => {
      const parent = chain[chain.length - 1];
      const c = new FakeControl({ type, id, isA, hidden: true, ...(parent ? { parent } : {}), ...more });
      chain.push(c);
      return c;
    };
    if (kind === "v2-filter") {
      add("sap.ui.comp.smartfilterbar.SmartFilterBar", "po::ListReport--listReportFilter", ["sap.ui.comp.filterbar.FilterBar"]);
      add("sap.ui.comp.smartfilterbar.SmartFilterBarFilterGroupItem", "__item718", ["sap.ui.comp.filterbar.FilterGroupItem"]);
      add("sap.ui.comp.smartfilterbar.SFBMultiInput", "po::ListReport--listReportFilter-filterItemControl_BASIC-Supplier", ["sap.m.InputBase"]);
      add("sap.ui.comp.valuehelpdialog.ValueHelpDialog", "po::ListReport--listReportFilter-filterItemControl_BASIC-Supplier-valueHelpDialog", ["sap.m.Dialog"], { props: { title: "Supplier" } });
    } else if (kind === "v4-filter") {
      add("sap.fe.macros.controls.FilterBar", "so::List--fe::FilterBar::SalesOrderManage", ["sap.ui.mdc.FilterBar"]);
      add("sap.ui.mdc.ValueHelp", "so::List--fe::FilterBar::SalesOrderManage::FilterFieldValueHelp::SoldToParty");
      add("sap.ui.mdc.valuehelp.Dialog", "__dialog5");
      add("sap.m.Dialog", "__dialog5-dialog", ["sap.m.Dialog"], { props: { title: "Sold-to Party" } });
    } else {
      add("sap.uxap.ObjectPageSubSection", "po::Details--GeneralInformationFacet1::SubSection");
      add("sap.ui.comp.smartfield.SmartField", "po::Details--GeneralInformationFacet1::Supplier::Field");
      add("sap.m.Input", "po::Details--GeneralInformationFacet1::Supplier::Field-input", ["sap.m.InputBase"]);
      add("sap.ui.comp.valuehelpdialog.ValueHelpDialog", "po::Details--GeneralInformationFacet1::Supplier::Field-input-valueHelpDialog", ["sap.m.Dialog"], { props: { title: "Supplier" } });
    }
    const dialog = chain[chain.length - 1]!;
    const table = add("sap.ui.table.Table", `${dialog.getId()}-table`, ["sap.ui.table.Table"]);
    const row = new FakeControl({ type: "sap.ui.table.Row", id: `${table.getId()}-rows-row0`, isA: ["sap.ui.table.Row"], parent: table });
    return [...chain, row];
  }
  /** The draft page (fake order, its draft known by its binding only, not by the address) with the value help open beside it. */
  async function beside(kind: Parameters<typeof valueHelp>[0], write: "on" | "off" = "off") {
    const s = await on("draft", write, true);
    const draw = s.o.world.draw.bind(s.o.world);
    s.o.world.draw = () => {
      draw();
      s.o.world.controls.push(...valueHelp(kind));
    };
    s.o.world.draw();
    return s;
  }
  for (const kind of ["v2-filter", "v4-filter"] as const)
    test(`a pick from the list's filter value help (${kind}) runs: it filters the list, not the draft`, async () => {
      const { o, act } = await beside(kind);
      const r = await act({ do: "press", id: "rows-row0" });
      expect([r.error, r.text]).toEqual([false, expect.not.stringContaining("did not open")]);
      expect(o.sent().join("\n")).toContain("rows-row0");
    });
  test("a pick from the value help of a field of the draft is refused and handed over (two-way); with writes on it runs", async () => {
    const off = await beside("v2-field");
    const r = await off.act({ do: "press", id: "rows-row0" });
    expect([r.error, r.text]).toEqual([true, expect.stringContaining("its value goes into a field, and it changes a draft this session did not open")]);
    expect(off.o.sent()).toEqual([]);
    const on_ = await beside("v2-field", "on");
    expect((await on_.act({ do: "press", id: "rows-row0" })).error).toBe(false);
  });
  test("the facts the guard reads: a filter value help is in the filter bar, a field's is not", () => {
    const facts = (kind: Parameters<typeof valueHelp>[0]) => {
      installPage(valueHelp(kind));
      try {
        return ui5Control({ handle: "rows-row0", op: "facts" }).facts;
      } finally {
        removePage();
      }
    };
    for (const kind of ["v2-filter", "v4-filter"] as const) {
      expect(facts(kind)).toMatchObject({ inFilterBar: true, inValueHelp: true });
      expect(draftChange({ do: "press", id: "rows-row0" }, facts(kind))).toBeUndefined();
    }
    expect(facts("v2-field")?.inFilterBar).toBeUndefined();
    expect(draftChange({ do: "press", id: "rows-row0" }, facts("v2-field"))).toContain("its value goes into a field");
  });
});

describe("draftParts: the keys a draft on screen is known by", () => {
  test("by its address; else by each binding's path cut at its draft key, and the draft ids it names", () => {
    expect(draftParts("#A-b", { hash: "#A-b&/X(IsActiveEntity=false)/to_I('1')" })).toEqual([{ keys: ["#A-b #A-b&/X(IsActiveEntity=false)"], own: false }]);
    const p = draftParts("#A-b", { hash: "#A-b&/X('1')", bound: [{ path: `${HEAD}/to_Item('10')`, ids: ["0a1b2c3d-0000-0000-0000-000000000001"], own: true }] });
    expect(p).toEqual([{ keys: [`#A-b ${HEAD}`, "#A-b draft 0a1b2c3d-0000-0000-0000-000000000001"], own: true, path: `${HEAD}/to_Item('10')` }]);
  });
});

describe("leaving a draft known only by its fields' binding: the note names no Discard Draft (SAP-189)", () => {
  test("the app's own draft: it may stay, and the user knows how the app removes it", () => {
    const n = leftDraftNote({ title: "Order", hash: "#A-b&/X('1')", bound: [{}] }, null);
    expect(n).toContain("it may stay on the server");
    expect(n).toContain("ask the user how it removes a draft");
    expect(n).not.toContain('press "Discard Draft"');
    expect(n).not.toContain("locked");
  });
  test("a draft the page shows as one: the note as before (two-way)", () => {
    expect(leftDraftNote({ title: "Order", hash: "#A-b&/X(IsActiveEntity=false)" }, null)).toContain('press "Discard Draft"');
  });
  test("what ui5Draft says of a page known only by its fields' binding gives that note", () => {
    const f = new FakeControl({ type: "sap.m.Input", id: "app--ref", isA: ["sap.m.InputBase"], props: { value: "", editable: true }, methods: { getBindingContext: (() => context(HEAD)) as never } });
    installPage([f], { title: "Order", hash: "#Order-manage&/Order('1')" });
    try {
      expect(leftDraftNote(ui5Draft(), null)).toContain("ask the user how it removes a draft");
    } finally {
      removePage();
    }
  });
});

describe("callers that judge for the guard say its SAP_WRITE (a missing one is judged as off)", () => {
  test("a repair's actions are judged with the run's writes", async () => {
    const { runRepairActions } = await import("../../../src/record/repair.js");
    const seen: unknown[] = [];
    const driver = { assess: async (_a: unknown, o: unknown) => (seen.push(o), { risk: "read", reason: "r" }) } as unknown as Parameters<typeof runRepairActions>[0];
    const screen = { windows: [], controls: [], logon: false, text: "" } as unknown as Parameters<typeof runRepairActions>[5];
    const test = { format: 1, name: "t", recorded: { at: "", surface: "fiori" }, start: {}, variables: {}, steps: [] } as unknown as Parameters<typeof runRepairActions>[1];
    const step = { action: { do: "key", key: "Tab" }, risk: "read" } as unknown as Parameters<typeof runRepairActions>[2];
    const repair = { why: "w", place: "instead", actions: [{ do: "key", key: "Tab" }] } as unknown as Parameters<typeof runRepairActions>[3];
    const run = (writes?: "on" | "off") => runRepairActions(driver, test, step, repair, {}, screen, async () => "", async () => screen, undefined, writes);
    await run("on");
    await run("off");
    await run();
    expect(seen).toEqual([{ writes: "on" }, { writes: "off" }, {}]);
  });
});

describe("F1: drafts", () => {
  afterAll(removePage);
  const draftHash = "#PurchaseOrder-manage&/C_PurchaseOrderTP(PurchaseOrder='4500000509',DraftUUID=guid'42010aa4-0003-1fd1-b9ea-33363d77a000')";
  test("a draft page says so on the view, with its Discard Draft button", () => {
    const discard = new FakeControl({ type: "sap.m.Button", id: "po::Details--discard", isA: ["sap.m.Button"], props: { text: "Discard Draft" } });
    installPage([discard], { title: "Purchase Order", hash: draftHash });
    const view = ui5Look({ compact: true }).split("\n");
    expect(view[1]).toStartWith('DRAFT this page is a draft, kept on the server: it locks the document for other users. Leaving the page keeps it; "Discard Draft" (#discard) deletes it');
    expect(ui5Draft()).toEqual({ title: "Purchase Order", hash: draftHash });
  });
  test("an active document is no draft", () => {
    installPage([new FakeControl({ type: "sap.m.Button", id: "po::Details--edit", props: { text: "Edit" } })], { hash: "#PurchaseOrder-manage&/C_PurchaseOrderTP(PurchaseOrder='4500000509',DraftUUID=guid'00000000-0000-0000-0000-000000000000')" });
    expect(ui5Look({ compact: true })).not.toContain("DRAFT");
    expect(ui5Draft()).toBeNull();
  });
  test("leaving a draft: the answer says the draft stays; staying on it says nothing", () => {
    const d = { title: "Purchase Order", hash: draftHash };
    expect(leftDraftNote(d, null)).toContain("the page you left was a draft");
    expect(leftDraftNote(d, d)).toBe("");
    expect(leftDraftNote(null, null)).toBe("");
  });
  test("Edit is refused with writes off", () => {
    const a = assessAction({ do: "press", id: "C_PurchaseOrderItemTP--edit" }, { type: "sap.uxap.ObjectPageHeaderActionButton", id: "x::C_PurchaseOrderItemTP--edit", text: "Edit" });
    expect(decide(policyFromEnv({ SAP_WRITE: "off" }), { do: "press", id: "C_PurchaseOrderItemTP--edit" }, a).run).toBe(false);
  });
});
