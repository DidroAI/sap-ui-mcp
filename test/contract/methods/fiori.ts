/**
 * Fiori: the real Fiori driver (src/fiori/driver.ts) on a fake Chrome tab
 * whose frame runs the driver's in-page functions (src/fiori/ui5.ts) for
 * real, against a small stand-in for SAPUI5 and the DOM (test/helpers/fiori-fixtures.ts)
 * that draws the scenario's app. What Playwright does with the element the
 * driver marked (fill, press, click) is done to that control; Enter and a
 * dialog's buttons move the app as the server would.
 *
 * Only what the launchpad says about itself (ui5Info), the idle wait and the
 * logon probe are answered without running them: they read the shell and the
 * network, not the app.
 */
import type { ChromeTab } from "../../../src/browser/chrome.js";
import type { SessionInfo } from "../../../src/core/types.js";
import { FioriDriver } from "../../../src/fiori/driver.js";
import { FakeControl, FakeEl, installPage, removePage } from "../../helpers/fiori-fixtures.js";
import { expect } from "bun:test";
import { Refused } from "../../../src/sdk/session.js";
import type { Ctx, MethodFixture, Opened } from "../contract.js";
import { type Field, type Items, ORDER_DE, ORDER_EN, type Place, type Scenario } from "../scenario.js";

const APP = "so::Obj--";

/** A label and the field it names; `editable` false for a field on a display page. */
function labelled(f: Field, editable: boolean, parent?: FakeControl, path?: string): FakeControl[] {
  const id = `${APP}${f.key}`;
  const label = new FakeControl({ type: "sap.m.Label", id: `${id}-label`, isA: ["sap.m.Label"], props: { text: f.label }, methods: { getLabelFor: () => id }, ...(parent ? { parent } : {}) });
  // The field's binding context (the object page's entity), as UI5 gives it: its path, and IsActiveEntity read from it.
  const ctx = path ? { getPath: () => path, getProperty: (p: string) => (p === "IsActiveEntity" ? !/IsActiveEntity=false/.test(path) : undefined) } : undefined;
  const methods = ctx ? { getBindingContext: (() => ctx) as never } : undefined;
  const input = new FakeControl({ type: "sap.m.Input", id, isA: ["sap.m.InputBase"], props: { value: f.value, editable }, ...(parent ? { parent } : {}), ...(methods ? { methods } : {}) });
  return [label, input];
}

/** A responsive table of the items (sap.m.Table with ColumnListItems), as in test/fiori/table-rows.test.ts; `bound` false: its binding gives no length. */
function table(name: string, t: Items, bound = true): FakeControl[] {
  const columns = t.columns.map((title) => ({ getVisible: () => true, getHeader: () => ({ getText: () => title }) }));
  const items: FakeControl[] = [];
  const tbl = new FakeControl({
    type: "sap.m.Table",
    id: `${APP}${name}`,
    isA: ["sap.m.Table"],
    methods: { getColumns: () => columns, getItems: () => items, getBinding: ((n: string) => (n === "items" && bound ? { getLength: () => t.rows.length } : undefined)) as never },
  });
  t.rows.forEach((row, i) => {
    const cells = row.map((text, c) => ({ getDomRef: () => new FakeEl(`${name}-${i}-${c}`), getText: () => text }));
    const item = new FakeControl({ type: "sap.m.ColumnListItem", id: `${APP}${name}-row-${i}`, isA: ["sap.m.ListItemBase"], parent: tbl, methods: { getCells: () => cells, getType: () => "Inactive" } });
    // A row's element sits inside the table's, as UI5 draws it.
    (item.dom as FakeEl).parentElement = tbl.dom;
    items.push(item);
  });
  return [tbl, ...items];
}

const inside = (child: FakeControl, parent: FakeControl) => {
  (child.dom as FakeEl).parentElement = parent.dom;
};

/** The fake app and launchpad of one Fiori tab. */
/** Fiori's own places: the order's object page with Edit, and the draft Edit made of it. */
export type FioriPlace = Place | "after" | "object" | "draft";

export class FioriWorld {
  place: FioriPlace;
  hash = "#SalesOrder-display";
  controls: FakeControl[] = [];
  title = "";
  toast = "";
  /**
   * The draft shows no sign of one on the page (SAP-189: a freestyle app with its own draft handling): no draft key in
   * the address, no Discard Draft button; only its fields' binding says so (draw again after setting it).
   */
  quiet = false;
  /** The items table's binding gives no length (draw again after setting it). */
  unbound = false;
  /** What Playwright and the keyboard did, in order. */
  inputs: string[] = [];
  /** The control the driver marked for Playwright, at the moment it asked. */
  private target: FakeControl | undefined;
  constructor(
    readonly s: Scenario,
    at: FioriPlace,
  ) {
    this.place = at;
    this.draw();
  }

  /** The app's controls on the place it is at. */
  draw(): void {
    const s = this.s;
    this.toast = "";
    this.hash = "#SalesOrder-display";
    if (this.place === "object" || this.place === "draft") {
      // A Fiori elements object page (OData V2 ids): Edit on the active document; Save and Discard Draft on its draft.
      const draft = this.place === "draft";
      this.title = s.display.title;
      const entity = `/SalesOrder(SalesOrder='4711',DraftUUID=guid'${draft ? "0a1b2c3d-0000-0000-0000-000000000001" : "00000000-0000-0000-0000-000000000000"}',IsActiveEntity=${draft ? "false" : "true"})`;
      if (draft) this.hash = this.quiet ? "#SalesOrder-display&/SalesOrder('4711')" : "#SalesOrder-display&/SalesOrder(SalesOrder='4711',DraftUUID=guid'00000000-0000-0000-0000-000000000000',IsActiveEntity=false)";
      const button = (id: string, text: string) => new FakeControl({ type: "sap.m.Button", id: `${APP}${id}`, isA: ["sap.m.Button"], props: { text, enabled: true }, handlers: { press: ["onPress"] } });
      // The object page's layout, whose "ui" model says whether it is in edit mode (fiori/ui5.ts ui5Editing).
      const ui = { getProperty: (p: string) => (p === "/editable" ? draft : undefined) };
      const layout = new FakeControl({ type: "sap.uxap.ObjectPageLayout", id: `${APP}ObjectPageLayout`, methods: { getModel: (m: string) => (m === "ui" ? ui : undefined) } });
      const own = draft ? [button("activate", "Save"), ...(this.quiet ? [] : [button("discard", "Discard Draft")])] : [button("edit", "Edit")];
      this.controls = [layout, ...s.display.header.flatMap((f) => labelled(f, draft && f.key !== "order", undefined, entity)), ...own];
      return;
    }
    if (this.place === "entry" || this.place === "after") {
      this.title = this.place === "after" ? s.popup.after : s.entry.title;
      this.controls = labelled({ ...s.entry.field, value: this.place === "after" ? s.entry.value : "" }, true);
      return;
    }
    if (this.place === "display") {
      this.title = s.display.title;
      this.toast = s.display.status.text;
      const t = new FakeControl({ type: "sap.m.Title", id: `${APP}title`, props: { text: s.display.title } });
      this.controls = [t, ...s.display.header.flatMap((f) => labelled(f, false)), ...table("items", s.display.items, !this.unbound)];
      return;
    }
    if (this.place === "filtered") {
      this.title = s.filtered.title;
      this.controls = table("filtered", s.filtered);
      return;
    }
    // Back from a changed order: the app asks whether to save, in a dialog.
    this.title = s.popup.behind;
    const ref = s.display.header[2] as Field;
    const page = labelled({ ...ref, value: "PO-1" }, true);
    const dlg = new FakeControl({ type: "sap.m.Dialog", id: "__dialog7", props: { title: s.popup.title } });
    const text = new FakeControl({ type: "sap.m.Text", id: "__text9", props: { text: s.popup.lines.join(" ") }, parent: dlg });
    const button = (id: string, label: string) => new FakeControl({ type: "sap.m.Button", id, isA: ["sap.m.Button"], props: { text: label, enabled: true }, parent: dlg, handlers: { press: ["onPress"] } });
    const kids = [text, button("__button10", s.popup.yes), button("__button11", s.popup.no), button("__button12", s.popup.cancel)];
    for (const k of kids) inside(k, dlg);
    this.controls = [...page, dlg, ...kids];
  }

  /** Runs one of the driver's in-page functions on the fake page. */
  run(fn: (...a: unknown[]) => unknown, arg: unknown): unknown {
    if (fn.name === "ui5Idle") return "idle (busy state, 1 ms)";
    if (fn.name === "ui5Logon") return false;
    if (fn.name === "ui5Info") return { ui5: true, launchpad: true, title: this.title, intent: "SalesOrder-display", system: "S4D", client: "100", user: "TESTER", sources: {} };
    installPage(this.controls, { title: this.title, hash: this.hash });
    const doc = (globalThis as unknown as { document: { querySelectorAll: (sel: string) => unknown[] } }).document;
    const base = doc.querySelectorAll;
    doc.querySelectorAll = (sel: string) => {
      if (sel.includes("sapMMessageToast") && this.toast) {
        const el = new FakeEl("toast");
        el.innerText = this.toast;
        return [el];
      }
      return base(sel);
    };
    try {
      const r = fn(arg);
      this.target = this.controls.find((c) => c.dom?.hasAttribute("data-sap-mcp-target")) ?? this.target;
      return r;
    } finally {
      removePage();
    }
  }

  /** The app's answer to Enter or a press. */
  private go(what: "enter" | FakeControl): void {
    const s = this.s;
    if (what === "enter" && this.place === "entry") {
      const v = this.controls.find((c) => c.getId() === `${APP}${s.entry.field.key}`)?.props.value;
      if (v === s.entry.value) {
        this.place = "display";
        this.draw();
      }
      return;
    }
    if (what !== "enter" && this.place === "popup" && what.props.text === s.popup.no) {
      this.place = "after";
      this.draw();
    }
    const id = what === "enter" ? "" : what.getId();
    if (this.place === "object" && id === `${APP}edit`) {
      this.place = "draft";
      this.draw();
    } else if (this.place === "draft" && (id === `${APP}discard` || id === `${APP}activate`)) {
      this.place = "object";
      this.draw();
      if (id === `${APP}activate`) this.toast = "Sales order 4711 was saved";
    }
  }

  tab(): ChromeTab {
    const locator = {
      first: () => locator,
      evaluate: async () => false,
      count: async () => (this.target ? 1 : 0),
      fill: async (v: string) => {
        this.inputs.push(`fill ${this.target?.getId()} ${v}`);
        if (this.target) this.target.props.value = v;
      },
      press: async (k: string) => {
        this.inputs.push(`press ${k} on ${this.target?.getId()}`);
        if (k === "Enter") this.go("enter");
      },
      click: async () => {
        this.inputs.push(`click ${this.target?.getId()}`);
        if (this.target) this.go(this.target);
      },
      dblclick: async () => this.inputs.push(`dblclick ${this.target?.getId()}`),
      focus: async () => {},
    };
    const url = "https://fiori.test/sap/bc/ui2/flp?sap-client=100#SalesOrder-display";
    const frame = {
      isDetached: () => false,
      url: () => url,
      evaluate: async (fn: (...a: unknown[]) => unknown, arg?: unknown) => this.run(fn, arg),
      waitForLoadState: async () => {},
      locator: () => locator,
    };
    const page = {
      frames: () => [frame],
      mainFrame: () => frame,
      url: () => url,
      title: async () => this.title,
      keyboard: {
        press: async (k: string) => {
          this.inputs.push(`key ${k}`);
          if (k === "Enter") this.go("enter");
        },
      },
      waitForTimeout: async () => {},
      waitForLoadState: async () => {},
      screenshot: async () => Buffer.from("PNG"),
      context: () => ({ request: { get: async () => ({ status: () => 200, text: async () => "{}", headers: () => ({}) }) } }),
    };
    return { id: "T1", title: this.title, url, page } as unknown as ChromeTab;
  }
}

export async function openFiori(s: Scenario, at: FioriPlace): Promise<Opened & { world: FioriWorld }> {
  const world = new FioriWorld(s, at);
  const info: SessionInfo = { id: "chrome:T1", surface: "fiori", where: "browser tab 1" };
  const driver = new FioriDriver(world.tab(), info, 1, { recordReplay: false, idleTimeoutMs: 2000 });
  await driver.refresh();
  return { driver, world, sent: () => world.inputs, close: async () => {} };
}

/** The SDK's readers find no control on a Fiori view: record/screen.ts `parseScreen` reads its app, toasts and text only. */
const NO_CONTROLS = "the SDK reads no fields, buttons or popups from a Fiori view (parseScreen reads its app, toasts and text only; backlog L3)";
const NO_ROWS = "a Fiori table read alone gives its rows for a range only (UI5 loads rows as they are needed): sap.grid(id).state() has none, state({ from, to }) and cell() read them";
const NO_TITLE = "sap.screen() has no title on Fiori (the PAGE line is not read)";
/** "No" in a dialog is not among the buttons Fiori's rules know to be safe (Cancel, Discard): rated a write, as any unknown button. */
const NO_IS_WRITE = 'Fiori rates "No" in a dialog a write, as any button its rules do not know (Cancel and Discard are known safe)';

const lines = (view: string) => view.split("\n");
/** The agent's line of a field: `Input #id "Label": "value"`, or with nothing after the colon when blank. */
const fieldLine = (f: Field) => (f.value ? `Input #${f.key} "${f.label}": "${f.value}" (read-only)` : `Input #${f.key} "${f.label}": (read-only)`);
/** A table's rows in the agent's view: under the table, one line each. */
// A row's handle is the shortest tail of its id that names it alone (ui5.ts idsOf): "row-0", one table on the page.
const rowLines = (_name: string, t: Items) => t.rows.map((r, i) => `  ColumnListItem #row-${i} row: ${r.join(" | ")}`);

async function readsInView(c: Ctx, s: Scenario, keys: (f: Field) => boolean) {
  const { sap, ids } = await c.sap(s, "display");
  const view = lines(await sap.look());
  for (const f of s.display.header.filter(keys)) {
    expect(view).toContain(fieldLine(f));
    expect((await sap.field(ids.field(f.key)).state()).found).toBe(false);
  }
  expect(view).toContain(`PAGE ${s.display.title} (#SalesOrder-display)`);
  expect((await sap.screen()).title).toBeUndefined();
  return { sap, view };
}

async function rowsInView(c: Ctx, s: Scenario, at: "display" | "filtered") {
  const { sap, ids } = await c.sap(s, at);
  const t = at === "display" ? s.display.items : s.filtered;
  const name = at === "display" ? "items" : "filtered";
  const view = lines(await sap.look());
  expect(view).toContain(`Table #${name} columns: ${t.columns.join(" | ")} (${t.rows.length} rows)`);
  const shown = view.filter((l) => l.startsWith("  ColumnListItem #row-")).map((l) => l.trimEnd());
  expect(shown).toEqual(rowLines(name, t).map((l) => l.trimEnd()));
  const grid = sap.grid(at === "display" ? ids.table : ids.filtered);
  expect((await grid.state()).rows).toEqual([]);
  const read = await grid.state({ from: 0, to: t.rows.length - 1 });
  expect({ titles: read.titles, rows: read.rows.map((r) => [r.n, ...r.cells]) }).toEqual({ titles: t.columns, rows: t.rows.map((r, n) => [n, ...r]) });
  expect(await grid.cell(1, t.columns[1] ?? "")).toBe(t.rows[1]?.[1] ?? "");
}

/** The popup in the agent's view: after the page, with its title, question and answers; the SDK sees none. */
async function popupInView(c: Ctx, s: Scenario) {
  const { sap } = await c.sap(s, "popup");
  const view = await sap.look();
  const page = view.indexOf(`PAGE ${s.popup.behind}`);
  expect(page).toBeGreaterThanOrEqual(0);
  expect(view.indexOf(`POPUP Dialog #__dialog7 "${s.popup.title}"`)).toBeGreaterThan(page);
  expect(view).toContain(`Text #__text9 "${s.popup.lines.join(" ")}"`);
  for (const b of [s.popup.yes, s.popup.no]) expect(view).toContain(`Button #__button1${b === s.popup.yes ? 0 : 1} "${b}"`);
  expect(await sap.popup()).toBeUndefined();
  expect(await sap.button(s.popup.yes).exists()).toBe(false);
}

async function ratings(c: Ctx, s: Scenario) {
  const { opened } = await c.sap(s, "popup");
  expect((await c.assess(opened, { do: "press", id: "__button10" })).risk).toBe("commit");
  expect(await c.assess(opened, { do: "press", id: "__button11" })).toMatchObject({ risk: "commit", reason: expect.stringContaining(`button "${s.popup.no}": button of a dialog that is not known to be safe`) });
}

export const fiori: MethodFixture = {
  method: "fiori",
  title: "Fiori (UI5 in Chrome)",
  open: openFiori,
  ids: (s) => ({ field: (key) => key, entry: s.entry.field.key, table: "items", filtered: "filtered" }),
  differences: {
    "header fields: label and value": { todo: `${NO_CONTROLS}; ${NO_TITLE}`, check: (c) => readsInView(c, ORDER_EN, (f) => f.value !== "").then(() => {}) },
    "blank field reads as blank": {
      todo: `${NO_CONTROLS}. The agent's view gives a blank field its label and nothing after it`,
      check: (c) => readsInView(c, ORDER_EN, (f) => f.value === "").then(() => {}),
    },
    "status bar message and its type": {
      differs: "a Fiori message is a toast: it has a text and no type",
      check: async (c) => {
        const { sap } = await c.sap(ORDER_EN, "display");
        expect(lines(await sap.look())).toContain(`TOAST "${ORDER_EN.display.status.text}"`);
        expect(await sap.status().state()).toEqual({ text: ORDER_EN.display.status.text });
      },
    },
    "table rows and cells": { differs: NO_ROWS, check: (c) => rowsInView(c, ORDER_EN, "display") },
    "filtered rows: only those shown, numbered from 0": { differs: NO_ROWS, check: (c) => rowsInView(c, ORDER_EN, "filtered") },
    "non-English logon: labels, values and message verbatim": {
      todo: NO_CONTROLS,
      check: async (c) => {
        const { sap, view } = await readsInView(c, ORDER_DE, () => true);
        expect(view).toContain(`TOAST "${ORDER_DE.display.status.text}"`);
        expect((await sap.status().state()).text).toBe(ORDER_DE.display.status.text);
        expect(view.filter((l) => l.startsWith("  ColumnListItem #row-")).map((l) => l.trimEnd())).toEqual(rowLines("items", ORDER_DE.display.items).map((l) => l.trimEnd()));
      },
    },
    "fill a field and press Enter": {
      todo: `${NO_CONTROLS}; ${NO_TITLE}`,
      check: async (c) => {
        const s = ORDER_EN;
        const { sap, ids, opened } = await c.sap(s, "entry");
        expect(lines(await sap.look())).toContain(`Input #order "${s.entry.field.label}":`);
        await sap.set(ids.entry, s.entry.value);
        await sap.key(0);
        // Playwright filled the field and left it with Tab (UI5 takes a value then), then Enter.
        expect(opened.sent()).toEqual([`fill ${APP}order ${s.entry.value}`, `press Tab on ${APP}order`, "key Enter"]);
        const view = lines(await sap.look());
        expect(view).toContain(`PAGE ${s.display.title} (#SalesOrder-display)`);
        expect(view).toContain(fieldLine({ ...(s.display.header[0] as Field) }));
        expect((await sap.status().state()).text).toBe(s.display.status.text);
      },
    },
    "writes off: typing and Enter still run": {
      todo: NO_TITLE,
      check: async (c) => {
        const s = ORDER_EN;
        const { sap, ids, opened } = await c.sap(s, "entry", "off");
        expect((await c.assess(opened, { do: "set", id: ids.entry, value: s.entry.value })).risk).toBe("navigate");
        await sap.set(ids.entry, s.entry.value);
        expect((await c.assess(opened, { do: "key", key: 0 })).risk).not.toBe("commit");
        await sap.key(0);
        expect(lines(await sap.look())).toContain(`PAGE ${s.display.title} (#SalesOrder-display)`);
        expect((await sap.screen()).title).toBeUndefined();
      },
    },
    "popup: on top, with its question and answers": { todo: NO_CONTROLS, check: (c) => popupInView(c, ORDER_EN) },
    "popup: Yes to save is a write, No is not": { differs: NO_IS_WRITE, check: (c) => ratings(c, ORDER_EN) },
    "popup: answering No closes it": {
      todo: `${NO_CONTROLS}: sap.button("No") finds no button; its id does`,
      check: async (c) => {
        const s = ORDER_EN;
        const { sap } = await c.sap(s, "popup");
        await expect(sap.button(s.popup.no).press()).rejects.toThrow(`button "${s.popup.no}" is not on the screen`);
        await sap.press("__button11");
        const view = await sap.look();
        expect(view).not.toContain("POPUP");
        expect(lines(view)).toContain(`PAGE ${s.popup.after} (#SalesOrder-display)`);
      },
    },
    "popup in German: Ja to save is a write, Nein is not": { differs: NO_IS_WRITE, check: (c) => ratings(c, ORDER_DE) },
    "writes off: Yes is refused and nothing is sent": {
      differs: `${NO_IS_WRITE}: with writes off No is refused too`,
      check: async (c) => {
        const { sap, opened } = await c.sap(ORDER_EN, "popup", "off");
        await expect(sap.press("__button10")).rejects.toBeInstanceOf(Refused);
        await expect(sap.press("__button11")).rejects.toBeInstanceOf(Refused);
        expect(opened.sent()).toEqual([]);
      },
    },
  },
};
