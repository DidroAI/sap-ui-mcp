/**
 * Fiori findings of the 0.7.0 review: a button of the draft's Discard popover that writes, Enter or Space on an
 * entry of a SelectDialog, a long dialog's question the reader's cut left out, an address that does not decode, and
 * leaving an app the agent may not work in. Synthetic control facts and fake pages.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { normalizeAction } from "../../src/core/action.js";
import { decide, policyFromEnv } from "../../src/core/guard.js";
import { assessAction, assessControl } from "../../src/fiori/risk.js";
import { type ControlFacts, ui5Control, ui5Open } from "../../src/fiori/ui5.js";
import { createServer } from "../../src/server.js";
import { FakeSurface } from "../helpers/fakes.js";
import { FakeControl, installPage, removePage } from "../helpers/fiori-fixtures.js";

const off = policyFromEnv({ SAP_WRITE: "off" });
const EN = { language: "en-US" };
const press = (f: ControlFacts, ctx = EN) => {
  const action = normalizeAction({ do: "press", id: f.id });
  const a = assessAction(action, f, ctx);
  return { risk: a.risk, run: decide(off, action, a, false, true).run };
};
const key = (name: string, focused: ControlFacts) => {
  const action = normalizeAction({ do: "key", key: name });
  const a = assessAction(action, undefined, { ...EN, focused });
  return { risk: a.risk, run: decide(off, action, a, false, true).run };
};

describe("the popover of a draft's Cancel: only its Discard is a navigation", () => {
  const popover = (more: Partial<NonNullable<ControlFacts["dialog"]>> = {}) => ({ type: "sap.m.Popover", title: "", text: "Discard all changes?", openedBy: "app::Obj--fe::FooterBar::StandardAction::Cancel", ...more });
  const button = (text: string, more: Partial<ControlFacts> = {}): ControlFacts => ({ type: "sap.m.Button", id: "__button9", text, dialog: popover(), ...more });
  test("a button there whose text or press handler writes is judged as any button", () => {
    expect(press(button("Save Draft", { handlers: ["onSaveDraft"] }))).toEqual({ risk: "commit", run: false });
    expect(press(button("Post"))).toEqual({ risk: "commit", run: false });
    expect(press(button("Discard", { handlers: ["onPostAll"] }))).toEqual({ risk: "commit", run: false });
    expect(press(button("Discard", { dialog: { type: "sap.m.Dialog", title: "", text: "" }, handlers: ["onSubmit"] }))).toEqual({ risk: "commit", run: false });
    // One of several buttons: not the popover that holds Discard alone.
    expect(assessControl(button("Weiter", { dialog: popover({ buttons: ["Weiter", "Abbrechen"] }) }), EN).rule).not.toBe("discards a draft");
  });
  test("its one Discard button stays a navigation, in any language", () => {
    for (const text of ["Discard", "Verwerfen", "Rejeter", "Descartar", "Απόρριψη"]) expect([text, press(button(text, { handlers: ["(anonymous)"] }))]).toEqual([text, { risk: "navigate", run: true }]);
    expect(assessControl(button("Discard", { dialog: { type: "sap.m.Dialog", title: "", text: "" } }), EN).rule).toBe("discards a draft");
  });
  test("a Discard whose handler names its own event still discards", () => {
    for (const h of ["onDiscardConfirm", "onConfirmDiscard", "handleDiscard"]) expect([h, press(button("Discard", { handlers: [h] }))]).toEqual([h, { risk: "navigate", run: true }]);
    // "cancel a document" may be a write: judged as any button.
    expect(press(button("Discard", { handlers: ["cancelDocument"] }))).toEqual({ risk: "commit", run: false });
  });
  test("an app's own Cancel (\"app--cancel\") is no draft's: the Yes of its question writes", () => {
    for (const text of ["Yes", "OK", "Continue", "Weiter"]) {
      const f = button(text, { handlers: ["(anonymous)"], dialog: popover({ openedBy: "app--cancel", text: "Cancel order 4711?", buttons: [text] }) });
      expect([text, assessControl(f, EN).rule === "discards a draft", press(f)]).toEqual([text, false, { risk: "commit", run: false }]);
    }
    // Its "Discard" button is still one.
    expect(press(button("Discard", { dialog: popover({ openedBy: "app--cancel" }) }))).toEqual({ risk: "navigate", run: true });
  });
  test("one of several buttons in the popover's content is not its Discard", () => {
    const pop = new FakeControl({ type: "sap.m.Popover", id: "__popover2", isA: ["sap.m.Popover"], props: { title: "" } });
    const next = new FakeControl({ type: "sap.m.Button", id: "__button7", isA: ["sap.m.Button"], props: { text: "Weiter" }, parent: pop });
    const back = new FakeControl({ type: "sap.m.Button", id: "__button8", isA: ["sap.m.Button"], props: { text: "Abbrechen" }, parent: pop });
    if (pop.dom) {
      pop.dom.innerText = "Änderungen verwerfen? Weiter Abbrechen";
      pop.dom.querySelectorAll = ((sel: string) => (sel === ".sapMPopoverCont .sapMBtn" ? [next.dom, back.dom] : [])) as never;
    }
    pop._oOpenBy = { getId: () => "app::Obj--fe::FooterBar::StandardAction::Cancel" };
    installPage([pop, next, back]);
    const f = ui5Control({ handle: "__button7", op: "facts" }).facts as ControlFacts;
    expect(f.dialog?.buttonCount).toBe(2);
    expect(assessControl(f, EN).rule).not.toBe("discards a draft");
    // The draft's popover with its one Discard in its content.
    if (pop.dom) pop.dom.querySelectorAll = ((sel: string) => (sel === ".sapMPopoverCont .sapMBtn" ? [next.dom] : [])) as never;
    const one = ui5Control({ handle: "__button7", op: "facts" }).facts as ControlFacts;
    expect(one.dialog?.buttonCount).toBe(1);
    expect(assessControl(one, EN).rule).toBe("discards a draft");
    removePage();
  });
});

describe("Enter and Space on an entry of a SelectDialog press it", () => {
  const entry = (title: string, confirms?: string[]): ControlFacts => ({
    type: "sap.m.StandardListItem",
    id: "app--sd-item1",
    text: "Smith",
    handlers: ["(anonymous)"],
    dialog: { type: "sap.m.Dialog", title, text: "", kind: "sap.m.SelectDialog", ...(confirms ? { confirms } : {}) },
  });
  test("in a dialog named for a write, or whose confirm handler writes, they are refused as the press is", () => {
    // "onSaveSelection" writes by its name alone (no act word); "onConfirmRelease" past its event's word.
    for (const f of [entry("Assign Processor"), entry("Select Employee", ["onAssignEmployee"]), entry("Select Employee", ["onSaveSelection"]), entry("Select Currency", ["onConfirmRelease"])]) {
      expect(press(f)).toEqual({ risk: "commit", run: false });
      expect(key("Enter", f)).toEqual({ risk: "commit", run: false });
      expect(key("Space", f)).toEqual({ risk: "commit", run: false });
    }
  });
  test("in a value list they only pick, whatever its confirm handler is called", () => {
    for (const h of ["(anonymous)", "onConfirm", "handleConfirm", "handleValueHelpConfirm", "onCurrencyConfirm", "onSelectDialogConfirm"]) {
      const f = entry("Select Currency", [h]);
      expect([h, press(f), key("Enter", f), key("Space", f)]).toEqual([h, ...Array(3).fill({ risk: "navigate", run: true })]);
    }
  });
  test("the reader gives an entry its SelectDialog's confirm handlers", () => {
    const sd = new FakeControl({ type: "sap.m.SelectDialog", id: "app--sd", hidden: true, handlers: { confirm: ["onAssignEmployee"] } });
    const inner = new FakeControl({ type: "sap.m.Dialog", id: "app--sd-dialog", isA: ["sap.m.Dialog"], props: { title: "Select Employee" }, parent: sd });
    const pick = new FakeControl({ type: "sap.m.StandardListItem", id: "app--sd-item1", isA: ["sap.m.ListItemBase"], props: { title: "Smith" }, parent: inner });
    const ok = new FakeControl({ type: "sap.m.Button", id: "app--sd-ok", isA: ["sap.m.Button"], props: { text: "OK" }, parent: inner });
    installPage([sd, inner, pick, ok]);
    const facts = ui5Control({ handle: "app--sd-item1", op: "facts" }).facts as ControlFacts;
    expect(facts.dialog?.confirms).toEqual(["onAssignEmployee"]);
    expect(key("Enter", facts)).toEqual({ risk: "commit", run: false });
    // Its OK runs the same confirm (0.8.2 field test): it carries the handlers too, and a confirm that writes refuses it.
    const okFacts = ui5Control({ handle: "app--sd-ok", op: "facts" }).facts as ControlFacts;
    expect(okFacts.dialog?.confirms).toEqual(["onAssignEmployee"]);
    expect(press(okFacts)).toEqual({ risk: "commit", run: false });
  });
});

describe("a long dialog's question, cut out of its text by the reader", () => {
  afterAll(removePage);
  const longDialog = (middle: string, title = "", button = "Weiter") => {
    const dlg = new FakeControl({ type: "sap.m.Dialog", id: "__dialog3", isA: ["sap.m.Dialog"], props: { title } });
    if (dlg.dom) dlg.dom.innerText = `${title} ${"Positionen 10 20 30 40 ".repeat(15)}${middle}${" Positionen 50 60 70 80".repeat(15)} ${button}`;
    const next = new FakeControl({ type: "sap.m.Button", id: "__button4", isA: ["sap.m.Button"], props: { text: button, type: "Emphasized" }, parent: dlg });
    installPage([dlg, next]);
    return ui5Control({ handle: "__button4", op: "facts" }).facts as ControlFacts;
  };
  test('a "?" that runs on into Chinese or Japanese text, or "??", still asks', () => {
    for (const q of ["删除订单?订单将被删除", "注文を削除しますか?注文", "Wirklich löschen?? Ja"]) {
      const f = longDialog(q);
      expect([q, f.dialog?.text.includes("?"), f.dialog?.asks]).toEqual([q, false, true]);
    }
    // OK of a dialog titled "Filter" that asks is not the OK of a filter.
    expect(press(longDialog("删除订单?订单", "Filter", "OK"))).toEqual({ risk: "commit", run: false });
  });
  test('a Greek ";" asks in a language the word table does not cover', () => {
    const f = longDialog("Διαγραφή παραγγελίας; Οι θέσεις διαγράφονται.");
    expect(f.dialog?.text.includes(";")).toBe(false);
    expect(assessControl(f, { language: "el" }).risk).toBe("commit");
    expect(assessControl(f, { language: "el" }).rule).toBe("confirms a question");
  });
});

describe("ui5Open: an address that does not decode", () => {
  afterAll(removePage);
  test("is compared as it is, not thrown", () => {
    installPage([], { hash: "#Shell-home?q=100%" });
    (globalThis as Record<string, unknown>).sap = { ushell: { Container: {} }, ui: { require: () => undefined } };
    expect(ui5Open("#Shell-home?q=100%")).toBe("SAME");
    expect(ui5Open("#SalesOrder-display?x=%E0%A4%A")).toBe("OK");
    expect((globalThis as { location: { hash: string } }).location.hash).toBe("#SalesOrder-display?x=%E0%A4%A");
  });
});

describe("leaving a Fiori app the agent may not work in", () => {
  test("the server opens the launchpad home, not /n", async () => {
    const surface = new FakeSurface("fiori");
    const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off", SAP_BLOCK_TCODES: "SalesOrder-change" }), surfaces: [surface], pollMs: 5 });
    const client = new Client({ name: "test", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    surface.add(
      { id: "chrome:1", system: "S4H", transaction: "SalesOrder-manage" },
      {
        onAct: (x, s) => {
          if (x.do === "press") s.info = { ...s.info, transaction: "SalesOrder-change" };
          if (x.do === "open" && x.app === "#Shell-home") s.info = { ...s.info, transaction: "Shell-home" };
        },
      },
    );
    const r = (await client.callTool({ name: "sap_act", arguments: { action: { do: "press", id: "chg" } } })) as { isError?: boolean; content: { text?: string }[] };
    const text = r.content.map((c) => c.text ?? "").join("\n");
    expect(r.isError).toBe(true);
    expect(text).toContain("opened the launchpad home (#Shell-home)");
    expect(text).not.toContain("/n");
    expect(surface.acts()).toEqual([{ do: "press", id: "chg" }, { do: "open", app: "#Shell-home" }]);
  });
  test("an app that keeps the tab (its data-loss question) is said to have stayed", async () => {
    const surface = new FakeSurface("fiori");
    const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off", SAP_BLOCK_TCODES: "SalesOrder-change" }), surfaces: [surface], pollMs: 5 });
    const client = new Client({ name: "test", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    surface.add(
      { id: "chrome:1", system: "S4H", transaction: "SalesOrder-manage" },
      {
        onAct: (x, s) => {
          if (x.do === "press") s.info = { ...s.info, transaction: "SalesOrder-change" };
        },
      },
    );
    const r = (await client.callTool({ name: "sap_act", arguments: { action: { do: "press", id: "chg" } } })) as { isError?: boolean; content: { text?: string }[] };
    const text = r.content.map((c) => c.text ?? "").join("\n");
    expect(r.isError).toBe(true);
    expect(text).toContain("could not leave it: the app stayed open");
    expect(text).not.toContain("opened the launchpad home");
    expect(surface.acts()).toEqual([{ do: "press", id: "chg" }, { do: "open", app: "#Shell-home" }]);
  });
});
