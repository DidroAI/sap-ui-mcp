/**
 * SAP-164: a Fiori draft saves each change on the server. With writes off, typing into a draft this session did
 * not open (the user's own, found on screen or reached from a list) and discarding it are refused with a hand-over;
 * a draft the user opened at the session's hand-over of Edit is the session's to fill in. Reading and moving still
 * run on a draft; with writes on nothing is refused.
 */
import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { policyFromEnv } from "../src/core/guard.js";
import { draftKey } from "../src/fiori/driver.js";
import { draftChange } from "../src/fiori/risk.js";
import type { ControlFacts } from "../src/fiori/ui5.js";
import { createServer } from "../src/server.js";
import { surfaceOf } from "./contract/contract.js";
import { type FioriPlace, openFiori } from "./contract/methods/fiori.js";
import { ORDER_EN } from "./contract/scenario.js";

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
async function on(at: FioriPlace, write: "on" | "off") {
  const o = await openFiori(ORDER_EN, at);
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
    expect(r.text).toContain('ask the user to fill in "reference" with "PO-1" in their SAP tab');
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
    expect(r.text).toContain("did not say whether it is a draft");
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
