/**
 * Fake launchpad tabs for the Fiori driver, without a browser: the driver's in-page functions run in this process.
 * - launchpadWorld: the functions run on fake controls (fiori-fixtures), the launchpad's own reads are answered, and
 *   a click lands on the element the driver marked (or never lands: `timeout`).
 * - scriptedDriver: each in-page function is answered by name from a script, and the keys pressed are kept.
 * Box is an element that holds other elements (a row and its cells), as a click's target is found in them.
 */
import type { ChromeTab } from "../../src/surfaces/browser/chrome.js";
import type { SessionInfo } from "../../src/core/types.js";
import { FioriDriver } from "../../src/surfaces/fiori/driver.js";
import { type FakeControl, FakeEl, installPage } from "./fiori-fixtures.js";

/** An element that holds other elements: a row and its cells, a cell and the link in it. */
export class Box extends FakeEl {
  kids: FakeEl[] = [];
  cls: string[] = [];
  rect = { width: 100, height: 20, top: 10, left: 10, bottom: 30, right: 110 };
  constructor(id: string, tag = "div", kids: FakeEl[] = []) {
    super(id, tag);
    for (const k of kids) this.add(k);
  }
  add(k: FakeEl): this {
    this.kids.push(k);
    k.parentElement = this;
    return this;
  }
  all(): FakeEl[] {
    return this.kids.flatMap((k) => [k, ...(k instanceof Box ? k.all() : [])]);
  }
  override getBoundingClientRect() {
    return this.rect;
  }
  override matches(sel: string) {
    return sel.split(",").some((s) => {
      const t = s.trim();
      if (t === this.tag) return true;
      if (t.startsWith(".")) return this.cls.includes(t.slice(1));
      const role = /^\[role='([^']+)'\]$/.exec(t)?.[1];
      return !!role && this.getAttribute("role") === role;
    });
  }
  override querySelectorAll(sel: string) {
    return this.all().filter((e) => (sel === "[data-sap-ui]" ? e.hasAttribute("data-sap-ui") : e.matches(sel)));
  }
  override querySelector(sel: string) {
    return this.querySelectorAll(sel)[0] ?? null;
  }
  override closest(sel: string): FakeEl | null {
    for (let e: FakeEl | null = this; e; e = e.parentElement) if (sel === "[data-sap-ui]" ? e.hasAttribute("data-sap-ui") : e.matches(sel)) return e;
    return null;
  }
  contains(e: FakeEl): boolean {
    for (let x: FakeEl | null = e; x; x = x.parentElement) if (x === this) return true;
    return false;
  }
}

/**
 * One launchpad tab on a fake page: the driver's in-page functions run on `controls` (fiori-fixtures), the launchpad's
 * own reads are answered. `timeout`: Playwright's click never lands. `popups`: the dialogs open (sap.m.InstanceManager).
 * `click`: what the page does when a click lands on a control (its id, and the element clicked); `controls` and
 * `popups` are read anew on every call, so it may change them (a dialog that opens).
 */
export function launchpadWorld(controls: FakeControl[], o: { timeout?: boolean; popups?: FakeControl[]; url?: string; client?: string; apps?: unknown; click?: (id: string, el: FakeEl | undefined) => void; page?: Parameters<typeof installPage>[1] } = {}) {
  const ran: { fn: string; arg?: unknown }[] = [];
  const clicked: string[] = [];
  const opened: string[] = [];
  const url = o.url ?? "https://flp.test/sap/bc/ui2/flp?sap-client=100#Shell-home";
  const install = () => {
    installPage(controls, o.page);
    const g = globalThis as Record<string, unknown>;
    const ui = (g.sap as { ui: { require: (n: string) => unknown } }).ui;
    const base = ui.require;
    ui.require = (n: string) => (n === "sap/m/InstanceManager" ? { getOpenDialogs: () => o.popups ?? [], getOpenPopovers: () => [] } : base(n));
    g.getComputedStyle = () => ({ overflowY: "visible", visibility: "visible", zIndex: "60" });
  };
  const markedEl = (): FakeEl | undefined => {
    for (const c of controls) {
      const els = [c.dom, ...Object.values(c.part), ...(c.dom instanceof Box ? c.dom.all() : [])].filter((e): e is FakeEl => !!e);
      const hit = els.find((e) => e.hasAttribute("data-sap-mcp-target"));
      if (hit) return hit;
    }
    return undefined;
  };
  const run = (fn: (...a: unknown[]) => unknown, arg?: unknown) => {
    ran.push({ fn: fn.name || "inline", arg });
    if (fn.name === "ui5Idle") return "idle (busy state, 1 ms)";
    if (fn.name === "ui5Logon") return false;
    if (fn.name === "ui5Info") return { ui5: true, launchpad: true, title: "Fixture", intent: "Shell-home", system: "S4D", client: o.client ?? "100", user: "TESTER", sources: {} };
    if (fn.name === "ui5Apps") return o.apps ?? { apps: [] };
    if (fn.name === "ui5Open") {
      opened.push(String(arg));
      return "OK";
    }
    if (!fn.name && typeof arg === "string" && arg.startsWith("data-sap-mcp")) {
      // The driver takes its mark off again.
      for (const c of controls) for (const e of [c.dom, ...Object.values(c.part), ...(c.dom instanceof Box ? c.dom.all() : [])]) e?.removeAttribute(arg);
      return undefined;
    }
    if (!fn.name) return "ui5";
    install();
    return fn(arg);
  };
  const act = async (what: string) => {
    const el = markedEl();
    if (o.timeout) throw new Error(`locator.${what}: Timeout 8000ms exceeded.`);
    // The control that drew the element: the row a cell of it belongs to, or the control itself.
    let id = el?.getAttribute("data-sap-ui") ?? undefined;
    for (let e = el?.parentElement; !id && e; e = e.parentElement) id = e.getAttribute("data-sap-ui") ?? undefined;
    clicked.push(id ?? el?.id ?? "?");
    o.click?.(id ?? el?.id ?? "?", el);
  };
  const locator = {
    first: () => locator,
    click: () => act("click"),
    dblclick: () => act("dblclick"),
    focus: async () => {},
    count: async () => (markedEl() ? 1 : 0),
    evaluate: async (fn: (e: unknown, a?: unknown) => unknown, arg?: unknown) => {
      const el = markedEl();
      install();
      return fn(el, arg);
    },
  };
  const frame = { isDetached: () => false, url: () => url, evaluate: async (fn: (...a: unknown[]) => unknown, arg?: unknown) => run(fn, arg), waitForLoadState: async () => {}, locator: () => locator };
  const page = {
    frames: () => [frame],
    mainFrame: () => frame,
    url: () => url,
    title: async () => "Fixture",
    keyboard: { press: async () => {} },
    waitForTimeout: async () => {},
    waitForLoadState: async () => {},
    isClosed: () => false,
    bringToFront: async () => {},
    evaluate: async () => ({ hidden: false, focus: true }),
  };
  const tab = { id: "T1", title: "Home", url, page } as unknown as ChromeTab;
  const info: SessionInfo = { id: "chrome:T1", surface: "fiori", where: "browser tab 1", system: "S4D", client: o.client ?? "100" };
  const driver = new FioriDriver(tab, info, 1, { recordReplay: false, idleTimeoutMs: 1000 });
  return { driver, ran, clicked, opened };
}

const INFO: SessionInfo = { id: "chrome:T1", surface: "fiori", where: "tab", system: "S4D", client: "100" };

/** A launchpad tab whose frame answers each in-page function by name (`answer` may look at the argument). */
function scriptedTab(answer: (name: string, arg: unknown) => unknown, ran: { fn: string; arg?: unknown }[], keys: string[]): ChromeTab {
  const frame = {
    isDetached: () => false,
    url: () => "https://host/sap/bc/ui2/flp",
    evaluate: async (fn: (...a: unknown[]) => unknown, arg?: unknown) => {
      ran.push({ fn: fn.name || "inline", arg });
      const a = answer(fn.name, arg);
      if (a !== undefined) return a;
      if (fn.name === "ui5Idle") return "idle (busy state, 1 ms)";
      if (fn.name === "ui5Logon") return false;
      return fn.name ? undefined : "ui5";
    },
    waitForLoadState: async () => {},
    locator: () => ({ first: () => ({ click: async () => Promise.reject(new Error("locator.click: Timeout 8000ms exceeded.")) }) }),
  };
  const page = {
    frames: () => [frame],
    mainFrame: () => frame,
    url: () => "https://host/sap/bc/ui2/flp",
    title: async () => "Manage Supplier Line Items",
    keyboard: { press: async (k: string) => void keys.push(k) },
    waitForTimeout: async () => {},
    waitForLoadState: async () => {},
  };
  return { id: "T1", title: "Home", url: page.url(), page } as unknown as ChromeTab;
}
export const scriptedDriver = (answer: (name: string, arg: unknown) => unknown) => {
  const ran: { fn: string; arg?: unknown }[] = [];
  const keys: string[] = [];
  return { d: new FioriDriver(scriptedTab(answer, ran, keys), INFO, 1, { recordReplay: false, idleTimeoutMs: 1000 }), ran, keys };
};
