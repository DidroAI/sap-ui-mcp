/**
 * A column of a Fiori table shown in one call (0.9.0 hunt, fiori-add-column-in-one-call): {"do":"select","id":<table>,
 * "col":"<title>, <title>"} opens the table's own settings, ticks the columns by title and presses OK, each step
 * judged as the same press sent alone. Open-ended field tests (M5 and 0.9.0, 68 Fiori runs): 9 runs opened View
 * Settings. The 4 that came from the note of a read by column, which now names the call, spent 4 or 5 turns there
 * (press, search or look, tick, OK); the 5 that pressed Settings themselves 2 to 5, and are now told the call.
 *
 * The guard: showing a column changes the view, which the user saves or not; it runs with writes off. On a table that
 * keeps its settings for the user on the server as they change (a smart table with a persistency key and no variant
 * management; a V4 table with a persistence provider and no variant management) the dialog's OK posts them (real
 * SAPUI5 1.71 to 1.154: POST /sap/bc/lrep/variants or /changes, layer USER): the call, and that OK pressed by hand,
 * are writes. So is the OK of a V2 smart chart's settings, which UI5 keeps by the same rule. Synthetic pages
 * (test/helpers/fiori-columns.ts), laid out as real SAPUI5 builds them.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { normalizeAction } from "../../../src/guard/action.js";
import { decide, policyFromEnv } from "../../../src/guard/guard.js";
import type { Action } from "../../../src/core/types.js";
import { createServer } from "../../../src/mcp/server.js";
import { FakeControl, installPage, removePage } from "../../helpers/fiori-fixtures.js";
import { chartPage, type Flavour, type TablePage, tablePage } from "../../helpers/fiori-columns.js";
import { pickColumns } from "../../../src/surfaces/fiori/columns.js";
import { ui5Control } from "../../../src/surfaces/fiori/page/control.js";
import { ui5Look } from "../../../src/surfaces/fiori/page/look.js";

afterEach(removePage);

const off = policyFromEnv({ SAP_WRITE: "off" });
const on = policyFromEnv({ SAP_WRITE: "on" });
const act = (a: Record<string, unknown>): Action => normalizeAction(a);
const show = (id: string, col: string) => act({ do: "select", id, col });
/** The two tables: a V2 smart table (named by its inner table, as the view lists it) and a V4 table. */
const TABLES: [string, TablePage, string][] = [
  ["a V2 smart table", { kind: "smart" }, "responsiveTable"],
  ["a V4 table", { kind: "mdc" }, "innerTable"],
];

describe("select with a table's id and col: its columns are shown through its own settings, in one call", () => {
  for (const [name, page, table] of TABLES) {
    test(`${name}: the call runs with writes off, and shows the columns named`, async () => {
      const w = tablePage(page);
      const action = show(table, "Net Due Date, Days in Arrears");
      const judged = await w.driver.assess(action, { writes: "off" });
      expect(judged.risk).toBe("navigate");
      expect(judged.reason).toContain('columns "Net Due Date", "Days in Arrears"');
      expect(judged.reason).toContain("saved only when the user saves the view");
      expect(decide(off, action, judged).run).toBe(true);
      // The act goes to the control judged: the table's whole id.
      expect(judged.resolved).toBe(w.ids.table);
      const said = await w.driver.act({ ...action, id: judged.resolved as string });
      expect(said).toContain('columns "Net Due Date", "Days in Arrears": shown');
      expect(said).toContain("not saved");
      // What a person does: Settings, the two rows' boxes, OK.
      expect(w.clicked).toEqual([w.ids.button, expect.stringMatching(/innerSelectionPanelTable-\d+$/), expect.stringMatching(/innerSelectionPanelTable-\d+$/), w.ids.ok]);
      expect(w.shown).toEqual(["Journal Entry", "Customer", "Company Code", "Amount", "Days in Arrears", "Net Due Date"]);
      expect(w.popups).toHaveLength(0);
      expect(w.posts).toEqual([]);
      expect(w.state.modified).toBe(true);
    });

    test(`${name} that keeps its settings on the server: a write, refused with writes off, nothing pressed`, async () => {
      const w = tablePage({ ...page, keeps: "server" });
      const action = show(table, "Net Due Date");
      const judged = await w.driver.assess(action, { writes: "off" });
      expect(judged.risk).toBe("commit");
      expect(judged.reason).toContain("saves its settings for the user on the server");
      const verdict = decide(off, action, judged, false, "fiori", "tab");
      const refused = verdict.run ? "" : verdict.refused;
      expect(refused).toContain("saves its settings for the user on the server");
      expect(refused).toContain("Only the user can allow writes (SAP_WRITE=on).");
      expect(w.clicked).toEqual([]);
      expect(w.posts).toEqual([]);
      // With writes on it runs, and the page saves as UI5 does.
      expect(decide(on, action, await w.driver.assess(action, { writes: "on" })).run).toBe(true);
      await w.driver.act({ ...action, id: judged.resolved as string });
      expect(w.shown).toContain("Net Due Date");
      expect(w.posts).toHaveLength(1);
    });

    test(`${name} with settings kept on the page only: runs with writes off`, async () => {
      const w = tablePage({ ...page, keeps: "page" });
      const judged = await w.driver.assess(show(table, "Net Due Date"), { writes: "off" });
      expect([judged.risk, judged.reason]).toEqual(["navigate", expect.stringContaining("kept on the page only")]);
    });
  }

  test("the table is named by its outer control too (the smart table, the V4 table)", async () => {
    for (const [page, id] of [[{ kind: "smart" }, "listReport"], [{ kind: "mdc" }, "LineItem"]] as [TablePage, string][]) {
      const w = tablePage(page);
      const judged = await w.driver.assess(show(id, "Net Due Date"), { writes: "off" });
      expect(judged.risk).toBe("navigate");
      expect(judged.resolved).toBe(w.ids.outer);
      await w.driver.act({ ...show(id, "Net Due Date"), id: w.ids.outer });
      expect(w.shown).toContain("Net Due Date");
    }
  });

  test("a V4 table: a persistence provider decides as SAPUI5 does (Global, Auto without a view, Transient)", async () => {
    const keeps = async (page: TablePage) => (await tablePage({ kind: "mdc", ...page }).driver.assess(show("innerTable", "Net Due Date"), { writes: "off" })).risk;
    expect(await keeps({ keeps: "page", provider: "Global" })).toBe("commit");
    expect(await keeps({ keeps: "page", provider: "Auto" })).toBe("commit");
    // Auto beside a variant management: the view keeps them.
    expect(await keeps({ keeps: "page", provider: "Auto", vm: true })).toBe("navigate");
    // Global saves whatever view there is.
    expect(await keeps({ keeps: "view", provider: "Global" })).toBe("commit");
    expect(await keeps({ keeps: "page", provider: "Transient" })).toBe("navigate");
    // A mode this server does not know is not known to save nothing.
    expect(await keeps({ keeps: "page", provider: "Later" })).toBe("commit");
  });

  test("a title is taken in any case, and by a part of it when one column alone has it", async () => {
    const w = tablePage();
    const said = await w.driver.act(show(w.ids.table, "net due date, payment block"));
    expect(said).toContain('columns "Net Due Date", "Item Payment Block": shown');
    expect(w.shown).toEqual(expect.arrayContaining(["Net Due Date", "Item Payment Block"]));
  });

  test("names the settings do not have: the others are shown, and the answer names the columns that come close", async () => {
    const w = tablePage();
    const said = await w.driver.act(show(w.ids.table, "Net Due Date, Arrears, Dunning Level"));
    expect(said).toContain('columns "Net Due Date": shown');
    // Two columns hold "Arrears": none is guessed.
    expect(said).toContain('not shown: "Arrears" (its settings have Days in Arrears | Disc. 1 Arrears)');
    expect(said).toContain('"Dunning Level" (its settings have no column of those words)');
    expect(w.shown).toEqual(["Journal Entry", "Customer", "Company Code", "Amount", "Net Due Date"]);
  });

  test("more names than one call takes: the first 20 are tried, and the answer names the rest", async () => {
    const titles = Array.from({ length: 30 }, (_x, i) => `Field ${String(i + 1).padStart(2, "0")}`);
    const w = tablePage({ titles });
    const said = await w.driver.act(show(w.ids.table, titles.slice(4, 26).join(", ")));
    expect(w.shown).toHaveLength(24);
    expect(said).toContain('"Field 24": shown');
    expect(said).toContain('; not tried: "Field 25", "Field 26" (20 columns a call: send those again)');
    expect(w.shown).not.toContain("Field 25");
  });

  test("no name fits: the settings are closed again with Cancel, nothing changes, and the error names what comes close", async () => {
    const w = tablePage();
    await expect(w.driver.act(show(w.ids.table, "Arrears"))).rejects.toThrow(
      'No column "Arrears" (its settings have Days in Arrears | Disc. 1 Arrears) in the settings of Table #responsiveTable; nothing was changed (its settings were closed again). Name a column by its title in those settings ({"do":"press","id":"listReport-btnPersonalisation"} opens them).',
    );
    expect(w.clicked).toEqual([w.ids.button, w.ids.cancel]);
    expect(w.popups).toHaveLength(0);
    expect(w.shown).toHaveLength(4);
    expect(w.state.modified).toBe(false);
  });

  test("columns already shown: said, Cancel pressed, nothing changes", async () => {
    const w = tablePage();
    const said = await w.driver.act(show(w.ids.table, "Customer, Amount"));
    expect(said).toContain('columns "Customer", "Amount": already shown; nothing was changed');
    expect(w.clicked).toEqual([w.ids.button, w.ids.cancel]);
    expect(w.state.modified).toBe(false);
  });

  test("a table without settings of its own, a column to hide: refused with what to do; settings open already: it goes on in them", async () => {
    const none = tablePage({ noSettings: true });
    await expect(none.driver.assess(show("responsiveTable", "Net Due Date"), { writes: "off" })).rejects.toThrow('Table #responsiveTable has no column settings of its own');
    const w = tablePage();
    await expect(w.driver.assess(act({ do: "select", id: "responsiveTable", col: "Customer", value: false }), { writes: "off" })).rejects.toThrow("only shows columns");
    // The table's settings are open already (the agent pressed Settings): the call goes on in them.
    w.open();
    const judged = await w.driver.assess(show("responsiveTable", "Net Due Date"), { writes: "off" });
    expect(judged.risk).toBe("navigate");
    await w.driver.act({ ...show("responsiveTable", "Net Due Date"), id: w.ids.table });
    expect(w.clicked).toEqual([expect.stringMatching(/innerSelectionPanelTable-\d+$/), w.ids.ok]);
    expect(w.shown).toContain("Net Due Date");
  });

  test("a press of the table's own Settings button says the call, which then goes on in the open settings", async () => {
    for (const [, page] of TABLES) {
      const w = tablePage(page);
      const said = await w.driver.act(act({ do: "press", id: w.ids.button }));
      const handle = page.kind === "mdc" ? "LineItem" : "listReport";
      expect(said).toContain(`(columns by title in one call: {"do":"select","id":"${handle}","col":"<title>, <title>"} ticks them here and presses OK)`);
      await w.driver.act(show(handle, "Net Due Date"));
      expect(w.clicked).toEqual([w.ids.button, expect.stringMatching(/innerSelectionPanelTable-\d+$/), w.ids.ok]);
      expect(w.shown).toContain("Net Due Date");
    }
  });

  test("the act presses an OK that saves only when the guard judged the call a write: not on its own", async () => {
    // No judgement before the act (a caller that skips the guard): the settings open, the OK is judged, Cancel.
    const w = tablePage({ keeps: "server" });
    await expect(w.driver.act(show(w.ids.table, "Net Due Date"))).rejects.toThrow("OK was not pressed, as it may write");
    expect(w.clicked).toEqual([w.ids.button, expect.stringMatching(/innerSelectionPanelTable-\d+$/), w.ids.cancel]);
    expect(w.posts).toEqual([]);
    expect(w.shown).toHaveLength(4);
    expect(w.popups).toHaveLength(0);
    // One judgement lets one act run.
    await w.driver.assess(show(w.ids.table, "Net Due Date"), { writes: "on" });
    await w.driver.act(show(w.ids.table, "Net Due Date"));
    expect(w.posts).toHaveLength(1);
    await expect(w.driver.act(show(w.ids.table, "Days in Arrears"))).rejects.toThrow("OK was not pressed, as it may write");
    expect(w.posts).toHaveLength(1);
  });

  test("the Settings button opens a dialog this server does not know: nothing is ticked, and the agent is told to go on by hand", async () => {
    const w = tablePage({ dialog: "other" });
    await expect(w.driver.act(show(w.ids.table, "Net Due Date"))).rejects.toThrow("the popup it opened is no settings dialog this server knows; no column was shown. Tick the columns there and press OK yourself");
    expect(w.clicked).toEqual([w.ids.button]);
    expect(w.popups).toHaveLength(1);
  });

  test("another popup is open: nothing is pressed, and the error says to answer it first", async () => {
    const w = tablePage();
    const other = new FakeControl({ type: "sap.m.Dialog", id: "__dialog9", isA: ["sap.m.Dialog"], props: { title: "Messages" }, methods: { isOpen: () => true, getButtons: () => [], getContent: () => [] } });
    w.controls.push(other);
    w.popups.push(other);
    await expect(w.driver.act(show(w.ids.table, "Net Due Date"))).rejects.toThrow("a popup is open, and it is not this table's settings. Answer or close it first.");
    expect(w.clicked).toEqual([]);
  });

  test("a table that saves its settings at once: its Settings button names no call; the agent ticks, and OK is the user's", async () => {
    const w = tablePage({ keeps: "server" });
    const said = await w.driver.act(act({ do: "press", id: w.ids.button }));
    expect(said).not.toContain("in one call");
    const judged = await w.driver.assess(show("responsiveTable", "Net Due Date"), { writes: "off" });
    expect(judged.refusal).toContain("To prepare it for the user, tick the columns in the table's settings and leave its OK to them");
  });

  test("the dialog as SAPUI5 1.108, 1.96 and 1.71 build it: the same call", async () => {
    for (const dialog of ["dialog", "wrapper", "p13n"] as const) {
      const w = tablePage({ dialog });
      const said = await w.driver.act(show(w.ids.table, "Net Due Date"));
      expect([dialog, said]).toEqual([dialog, expect.stringContaining('columns "Net Due Date": shown')]);
      expect(w.clicked).toEqual([w.ids.button, expect.stringMatching(/-\d+$/), w.ids.ok]);
      expect(w.shown).toContain("Net Due Date");
    }
  });

  test("select with a row is a row's select as before; a control that is no table is not asked for columns", async () => {
    const w = tablePage();
    const judged = await w.driver.assess(act({ do: "select", id: "responsiveTable", row: 0 }), { writes: "off" });
    expect(judged.reason).not.toContain("columns");
    expect(judged.resolved).toBe(w.ids.table);
    const button = await w.driver.assess(act({ do: "select", id: "btnPersonalisation", col: "Net Due Date" }), { writes: "off" });
    expect(button.reason).not.toContain("columns");
  });
});

describe("the settings dialog's own OK, pressed by hand", () => {
  for (const dialog of ["popup", "dialog", "wrapper", "p13n"] as const) {
    for (const kind of ["smart", "mdc"] as const) {
      // A V4 table has no dialog of the two older shapes.
      if (kind === "mdc" && (dialog === "p13n" || dialog === "wrapper")) continue;
      test(`${kind}, ${dialog}: a view setting runs with writes off; on a table that saves its settings at once it is a write`, async () => {
        const view = tablePage({ kind, dialog });
        view.open();
        const ok = act({ do: "press", id: view.ids.ok });
        const a = await view.driver.assess(ok, { writes: "off" });
        expect([a.risk, a.reason]).toEqual(["navigate", expect.stringContaining("agrees to a filter, sort or layout dialog")]);
        expect(decide(off, ok, a).run).toBe(true);

        const server = tablePage({ kind, dialog, keeps: "server" });
        server.open();
        const b = await server.driver.assess(act({ do: "press", id: server.ids.ok }), { writes: "off" });
        expect([b.risk, b.reason]).toEqual(["commit", expect.stringContaining("saves these settings for the user on the server")]);
        expect(decide(off, act({ do: "press", id: server.ids.ok }), b).run).toBe(false);
        // Cancel declines, and a tick alone saves nothing: both run.
        expect((await server.driver.assess(act({ do: "press", id: server.ids.cancel }), { writes: "off" })).risk).toBe("navigate");
        expect((await server.driver.assess(act({ do: "check", id: server.ids.row("Net Due Date"), value: true }), { writes: "off" })).risk).toBe("navigate");
        // A table whose settings stay on the page: its OK runs.
        const page = tablePage({ kind, dialog, keeps: "page" });
        page.open();
        expect((await page.driver.assess(act({ do: "press", id: page.ids.ok }), { writes: "off" })).risk).toBe("navigate");
      });
    }
  }

  test("the view's own Save stays a write, before and after columns were shown", async () => {
    const w = tablePage();
    const save = act({ do: "press", id: w.ids.save });
    expect(decide(off, save, await w.driver.assess(save, { writes: "off" })).run).toBe(false);
    await w.driver.act(show(w.ids.table, "Net Due Date"));
    expect(w.state.modified).toBe(true);
    const again = await w.driver.assess(save, { writes: "off" });
    expect(again.risk).toBe("commit");
    expect(decide(off, save, again).run).toBe(false);
  });

  test("another dialog hung on the table is no settings dialog: its OK stays a write, and it is not said to save settings", async () => {
    for (const keeps of ["view", "server"] as const) {
      const w = tablePage({ keeps });
      const table = w.controls.find((c) => c.getId() === w.ids.table) as FakeControl;
      const buttons: FakeControl[] = [];
      // An app's own dialog, a dependent of the table as the settings dialog is, with no p13n container in it.
      const own = new FakeControl({ type: "sap.m.Dialog", id: "__dialog5", isA: ["sap.m.Dialog"], parent: table, props: { title: "Assign" }, methods: { isOpen: () => true, getButtons: (() => buttons) as never, getContent: () => [] } });
      buttons.push(new FakeControl({ type: "sap.m.Button", id: "__button50", isA: ["sap.m.Button"], parent: own, props: { text: "OK", type: "Emphasized", enabled: true } }));
      // A value help of a field in one of the table's rows: further down in the table, not the table's own dialog.
      const row = w.controls.find((c) => c.getId() === `${w.ids.table}-__clone0`) as FakeControl;
      const vhButtons: FakeControl[] = [];
      const vh = new FakeControl({ type: "sap.m.Dialog", id: "__dialog6", isA: ["sap.m.Dialog"], parent: row, props: { title: "Define Conditions" }, methods: { isOpen: () => true, getButtons: (() => vhButtons) as never, getContent: () => [] } });
      vhButtons.push(new FakeControl({ type: "sap.m.Button", id: "__button60", isA: ["sap.m.Button"], parent: vh, props: { text: "OK", type: "Emphasized", enabled: true } }));
      w.controls.push(own, ...buttons, vh, ...vhButtons);
      w.popups.push(own);
      const a = await w.driver.assess(act({ do: "press", id: "__button50" }), { writes: "off" });
      expect([keeps, a.risk, a.reason]).toEqual([keeps, "commit", expect.stringContaining("agrees to a dialog that is not known to be safe")]);
      installPage(w.controls);
      expect(ui5Control({ handle: "__button50", op: "facts" }).facts?.dialog?.kind).toBeUndefined();
      expect(ui5Control({ handle: "__button60", op: "facts" }).facts?.dialog?.savesSettings).toBeUndefined();
      // Its OK is judged as before: a dialog titled for conditions that says nothing else.
      expect(ui5Control({ handle: "columns-none", op: "columns" }).status).toBe("NOTFOUND");
      expect(ui5Control({ handle: w.ids.table, op: "columns" }).columns?.dialog).toBeUndefined();
    }
  });

  test("the facts say whose dialog it is: the smart table's or the V4 table's, not another dialog's", () => {
    const w = tablePage({ keeps: "server" });
    w.open();
    installPage(w.controls);
    expect(ui5Control({ handle: w.ids.ok, op: "facts" }).facts?.dialog?.savesSettings).toBe(true);
    const view = tablePage();
    view.open();
    installPage(view.controls);
    expect(ui5Control({ handle: view.ids.ok, op: "facts" }).facts?.dialog?.savesSettings).toBeUndefined();
    // SAPUI5 1.108 and 1.96 draw a plain Dialog around a control of a p13n class: known by that control, on a table.
    for (const [dialog, kind] of [["dialog", "sap.m.p13n.Container"], ["wrapper", "sap.ui.mdc.p13n.panels.Wrapper"]] as const) {
      const plain = tablePage({ dialog });
      plain.open();
      installPage(plain.controls);
      expect(ui5Control({ handle: plain.ids.ok, op: "facts" }).facts?.dialog?.kind).toBe(kind);
    }
  });
});

/**
 * A V2 smart chart keeps its settings as a smart table does: with a persistency key and no variant management it
 * saves them when its settings dialog is confirmed (real SAPUI5 1.71 to 1.154: POST /sap/bc/lrep/variants/ and
 * /changes/). Review of #344: SAPUI5 1.108 builds that dialog as it builds a table's, a plain Dialog around a p13n
 * container, and the container alone made its OK a settings dialog's, which runs.
 */
describe("a smart chart's settings dialog: its OK saves by the same rule as a smart table's", () => {
  const FLAVOURS: [Flavour, string][] = [
    ["popup", "1.110 and later"],
    ["dialog", "1.108"],
    ["wrapper", "1.96"],
    ["p13n", "1.71 and 1.84"],
  ];
  for (const [dialog, line] of FLAVOURS) {
    test(`as SAPUI5 ${line} builds it: a write on a chart that saves its settings at once; a view setting on a chart with a view`, async () => {
      const server = chartPage({ keeps: "server", dialog });
      const ok = act({ do: "press", id: server.ids.ok });
      const a = await server.driver.assess(ok, { writes: "off" });
      expect([a.risk, a.reason]).toEqual(["commit", expect.stringContaining("saves these settings for the user on the server")]);
      expect(decide(off, ok, a).run).toBe(false);
      expect(decide(on, ok, await server.driver.assess(ok, { writes: "on" })).run).toBe(true);
      // Cancel declines: it runs.
      expect(decide(off, act({ do: "press", id: server.ids.cancel }), await server.driver.assess(act({ do: "press", id: server.ids.cancel }), { writes: "off" })).run).toBe(true);
      installPage(server.controls);
      expect(ui5Control({ handle: server.ids.ok, op: "facts" }).facts?.dialog?.savesSettings).toBe(true);

      for (const keeps of ["view", "page"] as const) {
        const w = chartPage({ keeps, dialog });
        const b = await w.driver.assess(act({ do: "press", id: w.ids.ok }), { writes: "off" });
        expect([keeps, b.risk, b.reason]).toEqual([keeps, "navigate", expect.stringContaining("agrees to a filter, sort or layout dialog")]);
        expect(decide(off, act({ do: "press", id: w.ids.ok }), b).run).toBe(true);
      }
    });
  }

  test("a plain dialog around a p13n control that hangs on no table and no chart is not known: its OK stays a write, as before", async () => {
    for (const dialog of ["dialog", "wrapper"] as const) {
      for (const keeps of ["view", "server"] as const) {
        const w = chartPage({ keeps, dialog, owner: "other" });
        const a = await w.driver.assess(act({ do: "press", id: w.ids.ok }), { writes: "off" });
        expect([dialog, keeps, a.risk]).toEqual([dialog, keeps, "commit"]);
        expect(decide(off, act({ do: "press", id: w.ids.ok }), a).run).toBe(false);
        installPage(w.controls);
        const facts = ui5Control({ handle: w.ids.ok, op: "facts" }).facts?.dialog;
        expect([facts?.kind, facts?.savesSettings]).toEqual([undefined, undefined]);
      }
    }
  });

  test("UI5's own popup and P13nDialog on a control this server does not know are judged as before: no new refusal", async () => {
    for (const dialog of ["popup", "p13n"] as const) {
      const w = chartPage({ keeps: "server", dialog, owner: "other" });
      const a = await w.driver.assess(act({ do: "press", id: w.ids.ok }), { writes: "off" });
      expect([dialog, a.risk, a.reason]).toEqual([dialog, "navigate", expect.stringContaining("agrees to a filter, sort or layout dialog")]);
    }
  });

  test("a chart is no table: the call that shows columns does not take it", async () => {
    const w = chartPage();
    const judged = await w.driver.assess(show("chart", "Region"), { writes: "off" });
    expect(judged.reason).not.toContain("columns");
  });
});

/**
 * With the table's settings open already (the agent pressed Settings, and may have ticked rows or typed a search
 * there), the dialog shows the agent's work, not the table's state (review of #344, on real SAPUI5 1.120 and 1.136: a
 * row ticked by hand was answered "already shown" and lost with Cancel; a column a search hid was answered as not in
 * the settings).
 */
describe("the call in settings the agent opened and worked in", () => {
  for (const dialog of ["popup", "p13n"] as const) {
    test(`${dialog}: a row the agent ticked is not taken for a column shown: OK is pressed, and the answer says so`, async () => {
      const w = tablePage({ dialog });
      await w.driver.act(act({ do: "press", id: w.ids.button }));
      await w.driver.act(act({ do: "check", id: w.ids.row("Net Due Date"), value: true }));
      const said = await w.driver.act(show(w.ids.table, "Net Due Date"));
      expect(said).toContain('columns "Net Due Date": ticked in its open settings already; OK pressed');
      expect(said).not.toContain("already shown");
      expect(w.clicked.slice(-1)).toEqual([w.ids.ok]);
      expect(w.shown).toContain("Net Due Date");
      expect(w.popups).toHaveLength(0);
    });
  }

  test("a row ticked by hand beside one the call ticks: both are shown, and the answer tells them apart", async () => {
    const w = tablePage();
    await w.driver.act(act({ do: "press", id: w.ids.button }));
    await w.driver.act(act({ do: "check", id: w.ids.row("Net Due Date"), value: true }));
    const said = await w.driver.act(show(w.ids.table, "Net Due Date, Days in Arrears"));
    expect(said).toContain('columns "Days in Arrears": shown');
    expect(said).toContain('ticked there already: "Net Due Date"');
    expect(w.shown).toEqual(expect.arrayContaining(["Net Due Date", "Days in Arrears"]));
  });

  test("no name fits: the settings the agent opened stay open with its ticks, and the error says so", async () => {
    const w = tablePage();
    await w.driver.act(act({ do: "press", id: w.ids.button }));
    await w.driver.act(act({ do: "check", id: w.ids.row("Net Due Date"), value: true }));
    const before = w.clicked.length;
    await expect(w.driver.act(show(w.ids.table, "Dunning Level"))).rejects.toThrow('No column "Dunning Level" (its settings have no column of those words) in the settings of Table #responsiveTable; nothing was changed, and its settings are still open as you left them.');
    expect(w.clicked).toHaveLength(before);
    expect(w.popups).toHaveLength(1);
    // The tick is still there: OK by hand shows the column.
    await w.driver.act(act({ do: "press", id: w.ids.ok }));
    expect(w.shown).toContain("Net Due Date");
  });

  for (const dialog of ["popup", "wrapper", "p13n"] as const) {
    test(`${dialog}: a search typed there hides rows: a column it hides is not said to be missing, and no part of a title is guessed`, async () => {
      const w = tablePage({ dialog });
      await w.driver.act(act({ do: "press", id: w.ids.button }));
      w.search("due");
      installPage(w.controls);
      const read = ui5Control({ handle: w.ids.table, op: "columns" }).columns?.dialog;
      expect(read?.rows?.map((r) => r.title)).toEqual(["Due Net (Symbol)", "Net Due Date"]);
      expect(read?.hidden).toBe(9);
      const said = await w.driver.act(show(w.ids.table, "Net Due Date, Days in Arrears, Symbol"));
      expect(said).toContain('columns "Net Due Date": shown');
      // "Days in Arrears" is a column of the settings, hidden by the search; "Symbol" is a part of one title among
      // the two rows listed, and may be a part of a hidden one too.
      expect(said).toContain('not shown: "Days in Arrears", "Symbol" (not among the 2 rows its settings listed: a search or "Show Selected" there hid 9 others; send those again)');
      expect(said).not.toContain("no column of those words");
      expect(w.shown).toContain("Net Due Date");
      expect(w.shown).not.toContain("Due Net (Symbol)");
      // The settings are closed now: the next call lists every column.
      expect(await w.driver.act(show(w.ids.table, "Days in Arrears"))).toContain('columns "Days in Arrears": shown');
    });
  }

  test("a search that hides every column named: nothing is pressed, and the error says to clear it", async () => {
    const w = tablePage();
    await w.driver.act(act({ do: "press", id: w.ids.button }));
    w.search("due");
    const before = w.clicked.length;
    await expect(w.driver.act(show(w.ids.table, "Days in Arrears"))).rejects.toThrow(
      'No column "Days in Arrears" among the 2 rows the settings of Table #responsiveTable list now: a search or "Show Selected" there hides 9 others; nothing was changed, and its settings are still open as you left them. Clear the search there (or press its Cancel) and send this again.',
    );
    expect(w.clicked).toHaveLength(before);
    expect(w.popups).toHaveLength(1);
  });
});

describe("pickColumns: the rows of the settings to tick for the titles asked", () => {
  const rows = [
    { id: "r0", title: "Customer", selected: true },
    { id: "r1", title: "Days in Arrears", selected: false },
    { id: "r2", title: "Disc. 1 Arrears", selected: false },
    { id: "r3", title: "Net Due Date", selected: false },
    { id: "r4", title: "Due Net (Symbol)", selected: false },
  ];
  test("the whole title first, in any case and spacing; then the one title that holds the words", () => {
    const p = pickColumns(rows, ["net  due DATE", "Symbol", "customer"]);
    expect(p.tick.map((r) => r.id)).toEqual(["r3", "r4"]);
    expect(p.already).toEqual(["Customer"]);
    expect(p.missing).toEqual([]);
  });
  test("several titles hold the words, or none: nothing is guessed, the close ones are named", () => {
    const p = pickColumns(rows, ["Arrears", "Due", "Dunning Area"]);
    expect(p.tick).toEqual([]);
    expect(p.missing).toEqual([
      { name: "Arrears", near: ["Days in Arrears", "Disc. 1 Arrears"] },
      { name: "Due", near: ["Net Due Date", "Due Net (Symbol)"] },
      { name: "Dunning Area", near: [] },
    ]);
  });
  test("a list that does not show every column: only a whole title names one, as a hidden title may hold the same words", () => {
    const listed = rows.filter((r) => /due/i.test(r.title));
    const p = pickColumns(listed, ["net due date", "Symbol", "Customer"], true);
    expect(p.tick.map((r) => r.id)).toEqual(["r3"]);
    expect(p.missing.map((m) => m.name)).toEqual(["Symbol", "Customer"]);
  });
  test("a column named twice is ticked once", () => {
    expect(pickColumns(rows, ["Net Due Date", "net due date"]).tick.map((r) => r.id)).toEqual(["r3"]);
  });
});

describe("a read by column names the call", () => {
  test("a column the table does not have: the settings may, and one call shows it", () => {
    const w = tablePage();
    installPage(w.controls);
    const read = ui5Look({ compact: true, id: "responsiveTable", cols: ["Journal Entry", "Net Due Date", "Days in Arrears"] });
    expect(read).toContain('NOTE no column "net due date", "days in arrears"; the columns are: Journal Entry | Customer | Company Code | Amount; its settings may have them: {"do":"select","id":"responsiveTable","col":"Net Due Date, Days in Arrears"} shows columns by title.');
    expect(read).not.toContain("btnPersonalisation");
  });
  test("a V4 table too; a table that saves its settings on the server says so", () => {
    const w = tablePage({ kind: "mdc", keeps: "server" });
    installPage(w.controls);
    const read = ui5Look({ compact: true, id: "innerTable", cols: ["Net Due Date"] });
    expect(read).toContain('its settings may have them: {"do":"select","id":"innerTable","col":"Net Due Date"} shows columns by title (a write: this table saves its settings for the user on the server).');
  });
  test("a table with no settings of its own keeps the old words", () => {
    const w = tablePage({ noSettings: true });
    installPage(w.controls);
    const read = ui5Look({ compact: true, id: "responsiveTable", cols: ["Net Due Date"] });
    expect(read).toContain('NOTE no column "net due date"; the columns are: Journal Entry | Customer | Company Code | Amount.');
  });
});

describe("through the MCP server, with writes off", () => {
  const call = async (page: TablePage, args: Record<string, unknown>) => {
    const w = tablePage(page);
    const info = { ...w.driver.info };
    const { server } = createServer({ policy: off, surfaces: [{ name: "fiori", discover: async () => [{ ...info }], open: async () => w.driver, doctor: async () => [] }], pollMs: 1 });
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test", version: "0" });
    await Promise.all([server.connect(a), client.connect(b)]);
    const r = (await client.callTool({ name: "sap_act", arguments: args })) as { content: { text: string }[]; isError?: boolean };
    await client.close();
    return { w, text: r.content.map((c) => c.text).join("\n"), isError: !!r.isError };
  };

  test("the call shows the column and answers with the table", async () => {
    const { w, text, isError } = await call({}, { do: "select", id: "responsiveTable", col: "Net Due Date" });
    expect(isError).toBe(false);
    expect(text).toContain('select columns "Net Due Date": shown');
    expect(text).toContain("Journal Entry | Customer | Company Code | Amount | Net Due Date");
    expect(w.posts).toEqual([]);
  });

  test("in a batch with a read of the table after it: one call shows the column and reads its cells", async () => {
    const { text, isError } = await call({}, { actions: [{ do: "select", id: "responsiveTable", col: "Net Due Date" }, { do: "look", id: "responsiveTable", cols: "Journal Entry,Net Due Date", rows: "0-1" }] });
    expect(isError).toBe(false);
    expect(text).toContain('columns "Net Due Date": shown');
    expect(text).toContain("Table #responsiveTable columns: Journal Entry | Net Due Date (2 rows");
    expect(text).toContain("Journal Entry 1 | Net Due Date 1");
    expect(text).not.toContain("NOTE no column");
  });

  test("on a table that saves its settings at once nothing is sent, and the refusal says why", async () => {
    const { w, text, isError } = await call({ keeps: "server" }, { do: "select", id: "responsiveTable", col: "Net Due Date" });
    expect(isError).toBe(true);
    expect(text).toContain("saves its settings for the user on the server");
    expect(w.clicked).toEqual([]);
    expect(w.posts).toEqual([]);
    expect(w.shown).toHaveLength(4);
  });
});
