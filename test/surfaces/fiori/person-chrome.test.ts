/**
 * SAP-234 in Chromium: the listeners a person recording puts in a Fiori tab (surfaces/fiori/person.ts) on a synthetic UI5 page:
 * real DOM and real clicks and keys, a stand-in for UI5's control registry. What a person clicks, picks and types
 * becomes the action sap_act takes; the server's own input is not the person's; the listeners leave with the watch.
 * Real OpenUI5 controls: scripts/dev/fiori-person-ui5.test.ts.
 *
 *   SAP_TEST_CHROME=/path/to/chrome bun test test/surfaces/fiori/person-chrome.test.ts
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { BrowserContext, Page } from "playwright-core";
import type { ChromeTab } from "../../../src/surfaces/browser/chrome.js";
import type { ObservedStep, PersonWatcher } from "../../../src/core/types.js";
import { NotRun } from "../../../src/act/batch.js";
import { FioriDriver } from "../../../src/surfaces/fiori/driver.js";
import { ui5PersonEvents } from "../../../src/surfaces/fiori/person.js";
import { openTestPage } from "../../helpers/shared-chrome.js";

// Each control: its UI5 classes (isA), its parent, its events, and what UI5 would do on a click (the page's own script).
const PAGE = `<!doctype html><title>Orders</title><body>
<div id="app--Order" data-sap-ui="app--Order"><input id="app--Order-inner" style="width:120px"><span id="app--Order-vhi" data-sap-ui="app--Order-vhi" style="display:inline-block;width:20px;height:20px">v</span></div>
<div id="app--Pin" data-sap-ui="app--Pin"><input id="app--Pin-inner" type="password"></div>
<div id="app--Customer" data-sap-ui="app--Customer"><input id="app--Customer-inner"></div>
<div id="__box4" data-sap-ui="__box4" style="width:120px;height:20px">Blocked only</div>
<div id="app--Status" data-sap-ui="app--Status" tabindex="0" style="width:120px;height:20px">Open</div>
<button id="app--btnGo" data-sap-ui="app--btnGo"><span>Go</span></button>
<button id="app--keep" data-sap-ui="app--keep" onmousedown="event.preventDefault()">Keep focus</button>
<button id="app--off" data-sap-ui="app--off">Disabled</button>
<p id="plain">Some text</p>
<div id="app--tb" data-sap-ui="app--tb" style="width:200px;height:20px">toolbar space</div>
<div id="__box6" data-sap-ui="__box6" tabindex="0" style="width:120px;height:20px">Include closed</div>
<div id="app--search" data-sap-ui="app--search"><input id="app--search-inner"><span id="app--search-search" style="display:inline-block;width:20px;height:20px">S</span></div>
<div id="app--Sup" data-sap-ui="app--Sup"><input id="app--Sup-inner"></div>
<ul id="supList"><li id="__item12" data-sap-ui="__item12">Acme Corp</li></ul>
<div id="app--grid" data-sap-ui="app--grid"><div id="app--grid-rowsel0" data-sap-ui-rowindex="0" style="height:20px">sel 0</div><div id="app--grid-rowsel1" data-sap-ui-rowindex="1" style="height:20px">sel 1</div></div>
<table><tr id="__clone10" data-sap-ui="__clone10"><td><span id="__text3" data-sap-ui="__text3">4500001</span></td><td><a id="__link5" data-sap-ui="__link5" href="#">C1</a></td></tr></table>
<div id="popover" style="border:1px solid">
  <ul id="app--Status-list" data-sap-ui="app--Status-list"><li id="__item1" data-sap-ui="__item1">Open</li><li id="__item2" data-sap-ui="__item2">Closed</li></ul>
  <ul><li id="__item9" data-sap-ui="__item9">C1</li></ul>
</div>
<div id="__dialog2" data-sap-ui="__dialog2"><b>Select Customer</b><button id="__dialog2-ok" data-sap-ui="__dialog2-ok">OK</button></div>
<script>
  const all = {};
  const ctl = (id, classes, o = {}) => (all[id] = {
    getId: () => id, isA: (t) => classes.includes(t), getParent: () => (o.parent ? all[o.parent] : null),
    getMetadata: () => ({ getName: () => classes[0], getAllEvents: () => Object.fromEntries((o.events ?? []).map((e) => [e, {}])), getAllProperties: () => ({ text: {} }), getAllAggregations: () => ({}) }),
    getText: () => o.text ?? "", getTitle: () => o.title ?? "", getType: () => o.type, getFocusDomRef: () => document.getElementById(id + "-inner"),
    getSelected: () => !!o.selected, getModeControl: () => null, getSelectedItem: () => (o.sel ? { getText: () => o.sel } : null),
    getDomRef: () => document.getElementById(id), getVisible: () => true, getTooltip_AsString: () => "", getProperty: (p) => (p === "text" ? o.text : undefined),
    hasListeners: (e) => (o.listens ?? o.events ?? []).includes(e), state: o,
  });
  const input = ["sap.m.Input", "sap.m.InputBase"];
  ctl("app--Order", input);
  ctl("app--Order-vhi", ["sap.ui.core.Icon"], { parent: "app--Order", events: ["press"] });
  ctl("app--Pin", input);
  ctl("app--Customer", input);
  ctl("__box4", ["sap.m.CheckBox"], { text: "Blocked only", events: ["select"] });
  ctl("app--Status", ["sap.m.Select"], { sel: "Open" });
  ctl("app--tb", ["sap.m.OverflowToolbar"], { events: ["press"], listens: [] });
  ctl("__box6", ["sap.m.CheckBox"], { text: "Include closed", events: ["select"] });
  ctl("app--search", ["sap.m.SearchField"], { events: ["search"] });
  ctl("app--Sup", ["sap.m.MultiInput", "sap.m.Input", "sap.m.InputBase"], { tokens: [] });
  all["app--Sup"].getTokens = () => all["app--Sup"].state.tokens;
  ctl("app--Sup-popover", ["sap.m.Popover"], { parent: "app--Sup" });
  ctl("app--Sup-list", ["sap.m.List"], { parent: "app--Sup-popover" });
  ctl("__item12", ["sap.m.StandardListItem", "sap.m.ListItemBase"], { parent: "app--Sup-list", title: "Acme Corp", events: ["press"] });
  ctl("__row0", ["sap.ui.table.Row"], { parent: "app--grid" });
  ctl("__row1", ["sap.ui.table.Row"], { parent: "app--grid" });
  ctl("app--grid", ["sap.ui.table.Table"]);
  all["app--grid"].getRows = () => [all.__row0, all.__row1];
  ctl("app--Status-popover", ["sap.m.Popover"], { parent: "app--Status" });
  ctl("app--Status-list", ["sap.m.SelectList"], { parent: "app--Status-popover" });
  ctl("__item1", ["sap.ui.core.Item"], { parent: "app--Status-list", text: "Open" });
  ctl("__item2", ["sap.ui.core.Item"], { parent: "app--Status-list", text: "Closed" });
  ctl("app--Customer-popover", ["sap.m.Popover"], { parent: "app--Customer" });
  ctl("app--Customer-list", ["sap.m.List"], { parent: "app--Customer-popover" });
  ctl("__item9", ["sap.m.StandardListItem", "sap.m.ListItemBase"], { parent: "app--Customer-list", title: "C1", events: ["press"] });
  ctl("app--btnGo", ["sap.m.Button"], { text: "Go", type: "Emphasized", events: ["press"] });
  ctl("app--keep", ["sap.m.Button"], { text: "Keep focus", events: ["press"] });
  ctl("app--off", ["sap.m.Button"], { text: "Disabled", events: ["press"] });
  all["app--off"].getEnabled = () => false;
  ctl("app--list", ["sap.m.Table"]);
  ctl("__clone10", ["sap.m.ColumnListItem", "sap.m.ListItemBase"], { parent: "app--list", events: ["press", "detailPress"] });
  ctl("__text3", ["sap.m.Text"], { parent: "__clone10" });
  ctl("__link5", ["sap.m.Link"], { parent: "__clone10", text: "C1", events: ["press"] });
  ctl("__dialog2", ["sap.m.Dialog"], { title: "Select Customer" });
  ctl("__dialog2-ok", ["sap.m.Button"], { parent: "__dialog2", text: "OK", events: ["press"] });
  const Element = { registry: { all: () => all }, getElementById: (id) => all[id] };
  window.sap = { ui: { getCore: () => ({ byId: (id) => all[id], getConfiguration: () => ({ getLanguage: () => "en" }) }), require: (n) => (n === "sap/ui/core/Element" ? Element : undefined) } };
  // What UI5 does after the listeners saw the click: the box ticks, a suggestion fills its field.
  addEventListener("click", (e) => {
    if (e.target.closest("#__box4")) all.__box4.state.selected = !all.__box4.state.selected;
    if (e.target.closest("#__item9")) document.getElementById("app--Customer-inner").value = "C1";
    if (e.target.closest("#__item2")) all["app--Status"].state.sel = "Closed";
    // A pick in a field of tokens: a token, and the text typed is gone.
    if (e.target.closest("#__item12")) {
      all["app--Sup"].state.tokens.push({ getText: () => "Acme Corp (1000)" });
      document.getElementById("app--Sup-inner").value = "";
    }
  });
  // Arrows choose in a dropdown without opening it; Escape puts back a field's value, after the listeners saw the key.
  addEventListener("keydown", (e) => {
    if (e.target.id === "app--Status" && e.key === "ArrowDown") all["app--Status"].state.sel = "In process";
    if (e.key === "Escape" && e.target.id === "app--Order-inner") e.target.value = e.target.dataset.was ?? "";
  });
  addEventListener("focusin", (e) => { if (e.target.id === "app--Order-inner") e.target.dataset.was = e.target.value; });
</script></body>`;

describe.skipIf(!process.env.SAP_TEST_CHROME)("Fiori: what a person does in the tab, as the page notes it", () => {
  let context: BrowserContext;
  let page: Page;
  let driver: FioriDriver;
  let watch: PersonWatcher;
  const steps: ObservedStep[] = [];
  // A call of the server's runs (server.ts queue.acting): the watch does not take the page's notes meanwhile.
  let busy = false;
  beforeAll(async () => {
    ({ context, page } = await openTestPage());
    await page.route("**/*", (r) => r.fulfill({ contentType: "text/html", body: PAGE }));
    await page.goto("https://flp.test/sap/bc/ui2/flp?sap-client=100#Order-manage");
    driver = new FioriDriver({ id: "T1", title: "Orders", url: page.url(), page } as unknown as ChromeTab, { id: "chrome:T1", surface: "fiori", where: "browser tab 1", client: "100" }, 1, { recordReplay: false, idleTimeoutMs: 2000 });
    watch = await driver.watchPerson(
      () => busy,
      (s) => void steps.push(s),
    );
  }, 60_000);
  afterAll(async () => {
    await context?.close();
  });
  /** The actions recorded from here, once the watch has taken them. */
  const seen = async (n: number) => {
    for (let i = 0; i < 100 && steps.length < n; i++) await page.waitForTimeout(50);
    await page.waitForTimeout(300);
    return steps.splice(0).map((s) => s.action);
  };

  test("a value typed and left, a value with Enter, a password's value never; the value-help icon is F4", async () => {
    await page.click("#app--Order-inner");
    await page.keyboard.type("4500001");
    await page.keyboard.press("Enter");
    await page.click("#app--Order-vhi");
    await page.click("#app--Pin-inner");
    await page.keyboard.type("s3cr3t");
    await page.click("#plain");
    const got = await seen(3);
    expect(got).toEqual([{ do: "set", id: "app--Order", value: "4500001", enter: true }, { do: "f4", id: "app--Order" }, { do: "set", id: "app--Pin", value: "" }]);
    expect(JSON.stringify(steps)).not.toContain("s3cr3t");
  }, 30_000);

  test("a password field's step says so, and what the page noted holds no value of it", async () => {
    await page.click("#app--Pin-inner");
    await page.keyboard.type("other");
    await page.click("#plain");
    for (let i = 0; i < 100 && !steps.length; i++) await page.waitForTimeout(50);
    const s = steps.splice(0);
    expect(s.map((x) => [x.action, x.password])).toEqual([[{ do: "set", id: "app--Pin", value: "" }, true]]);
    expect(JSON.stringify(s)).not.toContain("other");
  }, 30_000);

  test("a checkbox with its new state, a dropdown's entry by its text, a suggestion as the field's value, a button, a row, a link in it; not a disabled button", async () => {
    await page.click("#__box4");
    await page.click("#app--Status");
    await page.click("#__item2");
    await page.click("#app--Customer-inner");
    await page.click("#__item9");
    await page.click("#app--btnGo span");
    await page.click("#__text3");
    await page.click("#__link5");
    await page.click("#app--off");
    await page.click("#plain");
    expect(await seen(7)).toEqual([
      { do: "check", id: "__box4", value: true },
      { do: "combo", id: "app--Status", value: "Closed" },
      { do: "set", id: "app--Customer", value: "C1" },
      { do: "press", id: "app--btnGo" },
      { do: "press", id: "__clone10" },
      { do: "press", id: "__link5" },
    ]);
  }, 30_000);

  test("what the page said of the control: a button's class, text and the popup it is in, rated by the Fiori rules", async () => {
    await page.click("#__dialog2-ok");
    for (let i = 0; i < 100 && !steps.length; i++) await page.waitForTimeout(50);
    const [s] = steps.splice(0);
    expect(s?.action).toEqual({ do: "press", id: "__dialog2-ok" });
    expect(s?.control).toEqual({ ui5: "sap.m.Button", label: "OK", popup: "Select Customer" });
    expect(s?.risk).toBeDefined();
  }, 30_000);

  test("keys: Escape, Ctrl+S (a save, rated so)", async () => {
    await page.click("#plain");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Control+s");
    expect(await seen(2)).toEqual([
      { do: "key", key: "Escape" },
      { do: "key", key: "Control+S" },
    ]);
  }, 30_000);

  test("a value typed, then a button that keeps the focus in the field: the value first; Escape that takes a typed value back is no step", async () => {
    await page.click("#app--Order-inner");
    await page.keyboard.press("Control+a");
    await page.keyboard.type("4500002");
    await page.click("#app--keep");
    await page.click("#app--Order-inner");
    await page.keyboard.type("9");
    await page.keyboard.press("Escape");
    await page.click("#plain");
    expect(await seen(2)).toEqual([
      { do: "set", id: "app--Order", value: "4500002" },
      { do: "press", id: "app--keep" },
    ]);
  }, 30_000);

  test("Space on a box, arrows in a dropdown, a search field's magnifier, a pick in a field of tokens, a grid row's selector", async () => {
    await page.focus("#__box6");
    await page.keyboard.press(" ");
    await page.focus("#app--Status");
    await page.keyboard.press("ArrowDown");
    await page.click("#app--search-inner");
    await page.keyboard.type("4711");
    await page.click("#app--search-search");
    await page.click("#app--Sup-inner");
    await page.keyboard.type("Acm");
    await page.click("#__item12");
    await page.click("#app--grid-rowsel1");
    await page.click("#plain");
    expect(await seen(5)).toEqual([
      { do: "check", id: "__box6", value: true },
      { do: "combo", id: "app--Status", value: "In process" },
      { do: "set", id: "app--search", value: "4711", enter: true },
      { do: "set", id: "app--Sup", value: "Acme Corp (1000)", enter: true },
      { do: "select", id: "__row1" },
    ]);
  }, 30_000);

  test("no step: empty toolbar space, F4 in a field without a value help, a value typed then taken back with Escape; a search's magnifier after its value went", async () => {
    await page.click("#app--tb");
    await page.click("#app--Pin-inner");
    await page.keyboard.press("F4");
    await page.click("#app--Order-inner");
    await page.keyboard.type("77");
    await page.keyboard.press("Escape");
    await page.click("#plain");
    // A search typed, left (its value handed on), then the magnifier: the search is a step of its own.
    await page.click("#app--search-inner");
    await page.keyboard.press("Control+a");
    await page.keyboard.type("4712");
    await page.click("#plain");
    await page.waitForTimeout(900);
    await page.click("#app--search-search");
    expect(await seen(2)).toEqual([
      { do: "set", id: "app--search", value: "4712" },
      { do: "set", id: "app--search", value: "4712", enter: true },
    ]);
  }, 30_000);

  test("the server's own input to the tab is not the person's, though no call of it was running when the page was read", async () => {
    // busy() stays false: the driver tells the page itself while it acts. (A page with a password field is a logon page to the driver.)
    await page.evaluate(() => document.getElementById("app--Pin")?.remove());
    expect(await driver.act({ do: "press", id: "app--btnGo" })).toContain("press");
    await page.waitForTimeout(500);
    await page.click("#app--keep");
    expect(await seen(1)).toEqual([{ do: "press", id: "app--keep" }]);
  }, 30_000);

  test("a value the person typed and did not leave, or left a moment before, is their step before the server's action, which is then not sent", async () => {
    // (A page with a password field is a logon page to the driver.)
    await page.evaluate(() => document.getElementById("app--Pin")?.remove());
    const act = () => driver.act({ do: "press", id: "app--btnGo" }).then((said) => said.split("\n")[0] ?? "", (e: unknown) => `not run: ${(e as Error).message}`);
    // Typed, the focus still in the field: the server's click would take it out, and the value went unnoted.
    await page.click("#app--Order-inner");
    await page.keyboard.press("Control+a");
    await page.keyboard.type("4500003");
    busy = true;
    expect(await act()).toContain("not run: the user acted in the tab after it was judged");
    busy = false;
    expect(await seen(1)).toEqual([{ do: "set", id: "app--Order", value: "4500003" }]);
    // Looked at again and sent again: it runs, and nothing of it is the person's.
    expect(await act()).toContain("press");
    await page.click("#app--keep");
    expect(await seen(1)).toEqual([{ do: "press", id: "app--keep" }]);
    // Typed and left for a text less than 400 ms before the action: noted first, not after it on the screen it left.
    await page.click("#app--Customer-inner");
    await page.keyboard.press("Control+a");
    await page.keyboard.type("C9");
    await page.click("#plain");
    busy = true;
    expect(await act()).toContain("not run: the user acted");
    busy = false;
    expect(await seen(1)).toEqual([{ do: "set", id: "app--Customer", value: "C9" }]);
    // A field the server filled with Enter keeps the focus: its value is the server's, not a step of the person's.
    busy = true;
    expect(await driver.act({ do: "set", id: "app--Customer", value: "C7", enter: true })).toContain("set");
    expect(await page.evaluate(() => [document.activeElement?.id, (document.activeElement as HTMLInputElement | null)?.value])).toEqual(["app--Customer-inner", "C7"]);
    expect(await act()).toContain("press");
    busy = false;
    await page.click("#app--keep");
    expect(await seen(1)).toEqual([{ do: "press", id: "app--keep" }]);
  }, 30_000);

  test("in the page: a note stays until a take names it handed on; a new document numbers anew; with no call for 2 minutes the listeners go", async () => {
    const other = await context.newPage();
    await other.route("**/*", (r) => r.fulfill({ contentType: "text/html", body: PAGE }));
    await other.goto("https://flp.test/sap/bc/ui2/flp?sap-client=100#Order-manage");
    const take = (o: Parameters<typeof ui5PersonEvents>[0]) => other.evaluate(ui5PersonEvents, o);
    const first = await take({ op: "take" });
    await other.click("#app--btnGo");
    const got = await take({ op: "take", ack: { doc: first.doc, n: 0 } });
    expect(got.events.map((e) => [e.kind, e.id, e.n])).toEqual([["press", "app--btnGo", 1]]);
    // A take whose answer was lost hands nothing on: the note is given again, until a take names it.
    expect((await take({ op: "take", ack: { doc: first.doc, n: 0 } })).events).toHaveLength(1);
    expect((await take({ op: "take", ack: { doc: first.doc, n: 1 } })).events).toEqual([]);
    // The server's own input is not noted.
    await take({ op: "server", on: true });
    await other.click("#app--btnGo");
    await take({ op: "server", on: false });
    expect((await take({ op: "take", ack: { doc: first.doc, n: 1 } })).events).toEqual([]);
    // A field the server fills and leaves while it acts: dropped at its end, not noted a moment later as the person's.
    await take({ op: "server", on: true });
    await other.click("#app--Order-inner");
    await other.keyboard.type("999");
    await other.keyboard.press("Tab");
    await take({ op: "server", on: false });
    await other.waitForTimeout(600);
    expect((await take({ op: "take", ack: { doc: first.doc, n: 1 } })).events).toEqual([]);
    // An action that ended without saying so: the next take with no action running notes the person again.
    await take({ op: "server", on: true });
    await take({ op: "take", ack: { doc: first.doc, n: 1 }, server: false });
    await other.click("#app--btnGo");
    expect((await take({ op: "take", ack: { doc: first.doc, n: 1 } })).events.map((e) => [e.kind, e.id])).toEqual([["press", "app--btnGo"]]);
    // Loaded again: another document, and an old number hides none of its notes.
    await other.reload();
    const again = await take({ op: "take", ack: { doc: first.doc, n: 1 } });
    expect(again.doc).not.toBe(first.doc);
    await other.click("#app--btnGo");
    expect((await take({ op: "take", ack: { doc: first.doc, n: 5 } })).events.map((e) => e.n)).toEqual([1]);
    // Nobody took the notes for 2 minutes (the server ended): the next event takes the listeners off.
    await other.evaluate(() => {
      (window as unknown as { __sapMcpPerson: { seen: number } }).__sapMcpPerson.seen -= 121_000;
    });
    await other.click("#app--keep");
    expect(await other.evaluate(() => "__sapMcpPerson" in window)).toBe(false);
    await other.close();
  }, 30_000);

  test("stop takes the listeners off: the page notes nothing more", async () => {
    await watch.stop();
    expect(await page.evaluate(() => "__sapMcpPerson" in window)).toBe(false);
    await page.click("#app--btnGo");
    await page.waitForTimeout(400);
    expect(steps).toEqual([]);
  }, 30_000);
});

// The person's Delete asks SAP first (a request pending 700 ms), then opens a confirmation whose Delete takes the focus.
const RACE = `<!doctype html><title>Order</title><body>
<div id="app--Note" data-sap-ui="app--Note"><input id="app--Note-inner" style="width:120px"></div>
<div id="app--Delete" data-sap-ui="app--Delete" onmousedown="event.preventDefault()" style="width:80px;height:20px">Delete</div>
<div id="dlg"></div>
<script>
  window.deleted = 0; window.enterInField = 0; window.pending = false;
  const all = {};
  const ctl = (id, classes, o = {}) => (all[id] = {
    getId: () => id, isA: (t) => classes.includes(t), getParent: () => null,
    getMetadata: () => ({ getName: () => classes[0], getAllEvents: () => ({ press: {} }), getAllProperties: () => ({ text: {} }), getAllAggregations: () => ({}) }),
    getText: () => o.text ?? "", getTitle: () => "", getType: () => "Default", getFocusDomRef: () => document.getElementById(id + "-inner"),
    getDomRef: () => document.getElementById(id), getVisible: () => true, getTooltip_AsString: () => "", getProperty: () => undefined,
    hasListeners: (e) => e === "press",
  });
  ctl("app--Note", ["sap.m.Input", "sap.m.InputBase"]);
  ctl("app--Delete", ["sap.m.Button"], { text: "Delete" });
  const Element = { registry: { all: () => all }, getElementById: (id) => all[id] };
  const Component = { registry: { all: () => ({ c: { oModels: { "": { hasPendingRequests: () => window.pending } } } }) } };
  window.sap = { ui: { getCore: () => ({ byId: (id) => all[id], getConfiguration: () => ({ getLanguage: () => "en" }) }),
    require: (n) => (n === "sap/ui/core/Element" ? Element : n === "sap/ui/core/Component" ? Component : undefined) } };
  document.getElementById("app--Delete").addEventListener("click", () => {
    window.pending = true;
    setTimeout(() => {
      window.pending = false;
      document.getElementById("dlg").innerHTML = '<div class="sapMDialog">Delete order?<button id="confirm">Delete</button></div>';
      const b = document.getElementById("confirm");
      b.addEventListener("keydown", (e) => { if (e.key === "Enter") window.deleted++; });
      b.focus();
    }, 700);
  });
  document.getElementById("app--Note-inner").addEventListener("keydown", (e) => { if (e.key === "Enter") window.enterInField++; });
</script></body>`;

describe.skipIf(!process.env.SAP_TEST_CHROME)("Fiori: a person recording leaves no wait between the guard's judgement and the server's input", () => {
  const contexts: BrowserContext[] = [];
  afterAll(async () => {
    for (const c of contexts) await c.close();
  });
  /** The Note field has the focus: Enter there was judged; the server's call runs (busy), and its act begins. */
  const judgedEnter = async (personClicksDelete: boolean) => {
    const { context, page } = await openTestPage();
    contexts.push(context);
    await page.route("**/*", (r) => r.fulfill({ contentType: "text/html", body: RACE }));
    await page.goto("https://flp.test/sap/bc/ui2/flp?sap-client=100#Order-manage");
    const driver = new FioriDriver({ id: "T1", title: "Order", url: page.url(), page } as unknown as ChromeTab, { id: "chrome:T1", surface: "fiori", where: "browser tab 1", client: "100" }, 1, { recordReplay: false, idleTimeoutMs: 5000 });
    const steps: ObservedStep[] = [];
    const watch = await driver.watchPerson(() => true, (s) => void steps.push(s));
    await page.click("#app--Note-inner");
    expect(await driver.look({ compact: true })).not.toContain("Delete order?");
    // Between the judgement and the act, the person clicks Delete: SAP is asked, the dialog comes 700 ms later.
    if (personClicksDelete) await page.click("#app--Delete");
    const said = await driver.act({ do: "key", key: "Enter" }).then((x) => x, (e: unknown) => e);
    await page.waitForTimeout(1000);
    const r = await page.evaluate(() => ({ deleted: (window as unknown as { deleted: number }).deleted, enterInField: (window as unknown as { enterInField: number }).enterInField }));
    await watch.stop();
    return { said, ...r, steps: steps.map((s) => s.action) };
  };

  test("no step of the person's since: the judged Enter goes to the field", async () => {
    const r = await judgedEnter(false);
    expect(typeof r.said).toBe("string");
    expect([r.deleted, r.enterInField]).toEqual([0, 1]);
  }, 60_000);

  test("the person clicked Delete meanwhile: the Enter is not sent (it would have pressed the dialog's Delete), and the click is their step", async () => {
    const r = await judgedEnter(true);
    expect(r.said).toBeInstanceOf(NotRun);
    expect((r.said as NotRun).message).toContain("the user acted in the tab after it was judged");
    expect([r.deleted, r.enterInField]).toEqual([0, 0]);
    expect(r.steps).toEqual([{ do: "press", id: "app--Delete" }]);
  }, 60_000);
});
