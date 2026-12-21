/**
 * Fiori gaps of the open-ended field test of 2026-12-16 (SAP-172): each of its 5 Fiori tasks hit one.
 * - SAP-173: "cols" naming a column the smart table hides was dropped with no word (fio-payment-blocks).
 * - SAP-174: a wrong intent guess named no app ("#SalesDocument-displayIncompleteDocs", fio-so-incomplete).
 * - The order of a list's rows was not said (fio-overdue, fio-stock-rm14).
 * - A growing list loads 20 rows at a time: a read past them answered "scroll, then read again" (fio-so-incomplete,
 *   fio-stock-rm14).
 * Synthetic controls (test/helpers/fiori-fixtures.ts) and launchpad services; the driver runs in the contract's fake Fiori tab.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { normalizeAction } from "../../src/core/action.js";
import { ui5Apps } from "../../src/fiori/driver.js";
import { ui5Control, ui5Look } from "../../src/fiori/ui5.js";
import { openFiori } from "../contract/methods/fiori.js";
import { ORDER_EN } from "../contract/scenario.js";
import { FakeControl, FakeEl, installPage, removePage } from "../helpers/fiori-fixtures.js";

afterEach(removePage);

// ---- SAP-174: app search

/** A launchpad whose catalogs hold `apps`, every one of which it can open. */
function launchpad(apps: { title: string; target: { semanticObject: string; action: string } }[]) {
  const g = globalThis as unknown as { window?: unknown };
  const had = g.window;
  g.window = {
    sap: {
      ushell: {
        Container: {
          getServiceAsync: async (n: string) =>
            n === "Navigation"
              ? { isNavigationSupported: async (t: { target: { shellHash: string } }[]) => t.map((x) => ({ supported: apps.some((a) => `#${a.target.semanticObject}-${a.target.action}` === x.target.shellHash.replace(/\?.*$/, "")) })) }
              : n === "ClientSideTargetResolution"
                ? { resolveHashFragment: async (h: string) => ({ url: `/sap/bc/ui5_ui5/x${h}` }) }
                : { getApps: async () => apps },
        },
      },
    },
  };
  return () => {
    g.window = had;
  };
}

const app = (title: string, so: string, action: string) => ({ title, target: { semanticObject: so, action } });
/** Apps of a sales launchpad, as the field test's catalogs had them: many share "Sales", "Document", "Display". */
const SALES = [
  app("List of Incomplete Documents", "SalesDocument", "listIncompleteDocuments"),
  app("List Incomplete Sales Documents (V.01)", "SalesOrder", "listIncompleteSalesDocuments"),
  app("My Inbox", "SalesDocument", "displayInbox"),
  app("Display Sales Documents", "SalesDocument", "display"),
  app("Display Sales Orders", "SalesOrder", "display"),
  app("Manage Sales Orders", "SalesOrder", "manageV2"),
  app("Sales Document Flow", "SalesDocument", "displayFlow"),
  app("Display Sales Document Changes", "SalesDocument", "displayChanges"),
  app("Track Sales Documents", "SalesDocument", "track"),
  app("Manage Customer Line Items", "Customer", "manageLineItems"),
  app("Display Stock", "Material", "displayStockOverview"),
];

describe("SAP-174: a wrong intent guess names the apps closest to its words", () => {
  test('"#SalesDocument-displayIncompleteDocs" (no suggestion on 12-16): the incomplete-documents apps come first', async () => {
    const back = launchpad(SALES);
    try {
      const r = await ui5Apps({ hash: "#SalesDocument-displayIncompleteDocs" });
      expect(r.ok).toBe(false);
      expect(r.apps[0]?.intent).toBe("#SalesDocument-listIncompleteDocuments");
      expect(r.apps.map((x) => x.intent)).toContain("#SalesOrder-listIncompleteSalesDocuments");
      expect(r.apps.map((x) => x.intent)).not.toContain("#Material-displayStockOverview");
    } finally {
      back();
    }
  });
  test('"#SalesDocument-displayIncompleteDocuments" (12-16: My Inbox named first): the word few apps have counts most', async () => {
    const back = launchpad(SALES);
    try {
      const r = await ui5Apps({ hash: "#SalesDocument-displayIncompleteDocuments" });
      expect(r.apps[0]?.intent).toBe("#SalesDocument-listIncompleteDocuments");
      expect(r.apps.findIndex((x) => x.title === "My Inbox")).not.toBe(0);
    } finally {
      back();
    }
  });
  test("a search by title words: the apps with those words, also by the start of a word", async () => {
    const back = launchpad(SALES);
    try {
      const words = await ui5Apps({ title: "incomplete sales docs" });
      expect(words.apps.slice(0, 2).map((x) => x.title).sort()).toEqual(["List Incomplete Sales Documents (V.01)", "List of Incomplete Documents"]);
      const one = await ui5Apps({ title: "incomplete" });
      expect(one.apps.map((x) => x.title)).toEqual(["List of Incomplete Documents", "List Incomplete Sales Documents (V.01)"]);
      // Words no app has: none named, and the catalogs were read.
      const none = await ui5Apps({ title: "warehouse putaway" });
      expect([none.apps, none.searched]).toEqual([[], true]);
    } finally {
      back();
    }
  });
  test("a transaction code still opens with Shell-startGUI when no app has every word of it", async () => {
    const back = launchpad([...SALES, app("Shell", "Shell", "startGUI")]);
    try {
      const r = await ui5Apps({ title: "VA05", tcode: "VA05" });
      expect(r.pick).toBe("#Shell-startGUI?sap-ui2-tcode=VA05");
    } finally {
      back();
    }
  });
  test("a code is not the start of a longer code: VL06 still opens with Shell-startGUI beside an app of VL06O", async () => {
    const back = launchpad([...SALES, app("Outbound Delivery Monitor (VL06O)", "OutboundDelivery", "monitor"), app("Shell", "Shell", "startGUI")]);
    try {
      expect((await ui5Apps({ title: "VL06", tcode: "VL06" })).pick).toBe("#Shell-startGUI?sap-ui2-tcode=VL06");
    } finally {
      back();
    }
  });
  test("the driver: words of apps the launchpad cannot start are not said to match nothing", async () => {
    const o = await openFiori(ORDER_EN, "display");
    const run = o.world.run.bind(o.world);
    o.world.run = (fn: (...a: unknown[]) => unknown, arg: unknown) => {
      if (fn.name === "ui5Apps") return { apps: [], unstartable: [{ title: "List of Incomplete Documents", intent: "#SalesDocument-listIncompleteDocuments" }], searched: true };
      return run(fn, arg);
    };
    const said = await o.driver.assess(normalizeAction({ do: "open", app: "incomplete documents" })).then(
      () => "",
      (e: Error) => e.message,
    );
    expect(said).toBe('No app the launchpad can open has most of the words "incomplete documents"; nothing was opened. The catalogs\' apps with those words cannot be started from an address: "List of Incomplete Documents". Ask the user to press their tile, or try other words of the app\'s title.');
  });
  test("the driver: words no app has, and an intent with no app of its words, say how to search by title words", async () => {
    const o = await openFiori(ORDER_EN, "display");
    const run = o.world.run.bind(o.world);
    o.world.run = (fn: (...a: unknown[]) => unknown, arg: unknown) => {
      if (fn.name === "ui5Apps") return { ...((arg as { hash?: string }).hash ? { ok: false } : {}), apps: [], searched: true };
      return run(fn, arg);
    };
    const refused = (a: string) =>
      o.driver.assess(normalizeAction({ do: "open", app: a })).then(
        () => "",
        (e: Error) => e.message,
      );
    const intent = await refused("#Foo-barBaz");
    expect(intent).toStartWith("This launchpad has no app #Foo-barBaz (not in the user's catalogs); nothing was opened. No app has most of its words: search by the words of the app's title");
    expect(intent).toContain('{"do":"open","app":"<words>"}');
    const words = await refused("warehouse putaway");
    expect(words).toStartWith('No app of the user\'s launchpad has most of the words "warehouse putaway"; nothing was opened. Try other words of the app\'s title');
  });
});

// ---- SAP-173: columns the smart table hides

const SMART = "app--fin.ap.lineitems.display.SmartTableItems";
const INNER = "app--fin.ap.lineitems.display.TableItems";

/** A smart table around an analytical table of `n` rows drawing `shown` from firstVisibleRow; one column hidden. */
function smartGrid(n = 3, shown = 3, sorters: { sPath: string; bDescending: boolean }[] = []) {
  let first = 0;
  const col = (key: string, title: string, visible = true) => ({
    getId: () => `${SMART}-${key}`,
    getVisible: () => visible,
    getLabel: () => ({ getText: () => title }),
    getSortProperty: () => key,
    data: (k: string) => (k === "p13nData" ? { columnKey: key, leadingProperty: key } : undefined),
  });
  const columns = [col("Supplier", "Supplier"), col("AccountingDocument", "Journal Entry"), col("PaymentBlockingReason", "Item Payment Block", false), col("AmountInCompanyCodeCurrency", "Amount (CoCode Crcy)")];
  const smart = new FakeControl({ type: "sap.ui.comp.smarttable.SmartTable", id: SMART, isA: ["sap.ui.comp.smarttable.SmartTable"], methods: { getTable: () => table } as never });
  const settings = new FakeControl({ type: "sap.m.OverflowToolbarButton", id: `${SMART}-btnPersonalisation`, isA: ["sap.m.Button"], props: { text: "Settings" }, parent: smart });
  const cell = (id: string, text: string) => ({ getDomRef: () => new FakeEl(id), getText: () => text });
  const rowsAt = (): FakeControl[] =>
    Array.from({ length: Math.min(shown, n - first) }, (_, i) => {
      const k = first + i;
      return new FakeControl({ type: "sap.ui.table.Row", id: `${INNER}-rows-row${i}`, methods: { getIndex: () => k, getBindingContext: () => ({}), getCells: () => [cell(`a${k}`, "17300001"), cell(`b${k}`, `51000001${String(k).padStart(2, "0")}`), cell(`c${k}`, `-${k + 1}.00 USD`)] } });
    });
  const table: FakeControl = new FakeControl({
    type: "sap.ui.table.AnalyticalTable",
    id: INNER,
    isA: ["sap.ui.table.Table", "sap.ui.table.AnalyticalTable"],
    parent: smart,
    methods: {
      getColumns: () => columns,
      getRows: () => rowsAt(),
      getFirstVisibleRow: () => first,
      setFirstVisibleRow: ((v: number) => {
        first = Math.max(0, Math.min(v, n - shown));
      }) as never,
      getBinding: ((k: string) => (k === "rows" ? { getLength: () => n, aSorter: sorters } : undefined)) as never,
    },
  });
  return { smart, settings, table };
}

describe("SAP-173: cols naming a column the table hides", () => {
  test("said by its title, with the settings that show it; the displayed columns asked for are read", () => {
    const g = smartGrid();
    installPage([g.smart, g.settings, g.table]);
    const out = ui5Look({ compact: true, id: "TableItems", cols: ["Supplier", "Journal Entry", "Item Payment Block", "PaymentBlockingReason"] });
    expect(out).toContain('NOTE not displayed: "Item Payment Block": columns the table hides, so their cells are not read; show them in the table\'s settings ({"do":"press","id":"btnPersonalisation"}: tick them under Columns, then OK), then read again.');
    expect(out).not.toContain("NOTE no column");
    expect(out).toContain("AnalyticalTable #TableItems columns: Supplier | Journal Entry (3 rows");
    expect(out).toContain("-rows-row0: 17300001 | 5100000100");
  });
  test("a name no built column has, displayed or hidden: 'no column', with the columns there are and the settings", () => {
    const g = smartGrid();
    installPage([g.smart, g.settings, g.table]);
    const out = ui5Look({ compact: true, id: "TableItems", cols: ["Supplier", "Dunning Level"] });
    expect(out).toContain('NOTE no column "dunning level"; the columns are: Supplier | Journal Entry | Amount (CoCode Crcy); other columns it can show are in its settings ({"do":"press","id":"btnPersonalisation"}).');
    expect(out).not.toContain("not displayed");
  });
  test("review of #228: some hidden columns built, not the one asked for: the settings are still named", () => {
    const g = smartGrid();
    const all = (g.table as unknown as { getColumns: () => { getId: () => string }[] }).getColumns();
    const other = { ...all[2], getId: () => `${SMART}-OtherHidden`, getLabel: () => ({ getText: () => "Other Hidden" }), getSortProperty: () => "OtherHidden", data: () => undefined };
    (g.table as unknown as { getColumns: () => unknown[] }).getColumns = () => [all[0], all[1], other, all[3]];
    installPage([g.smart, g.settings, g.table]);
    const out = ui5Look({ compact: true, id: "TableItems", cols: ["Supplier", "Item Payment Block"] });
    expect(out).toContain('NOTE no column "item payment block"; the columns are: Supplier | Journal Entry | Amount (CoCode Crcy); other columns it can show are in its settings ({"do":"press","id":"btnPersonalisation"}).');
  });
  test("a table with no settings button: 'no column' with the columns there are, nothing more", () => {
    const g = smartGrid();
    installPage([g.smart, g.table]);
    const out = ui5Look({ compact: true, id: "TableItems", cols: ["Dunning Level"] });
    expect(out).toContain('NOTE no column "dunning level"; the columns are: Supplier | Journal Entry | Amount (CoCode Crcy).');
  });
  test("a smart table whose hidden columns are not built yet: the settings are named for them", () => {
    const g = smartGrid();
    const shown = (g.table as unknown as { getColumns: () => { getVisible: () => boolean }[] }).getColumns().filter((c) => c.getVisible());
    (g.table as unknown as { getColumns: () => unknown[] }).getColumns = () => shown;
    installPage([g.smart, g.settings, g.table]);
    const out = ui5Look({ compact: true, id: "TableItems", cols: ["Item Payment Block"] });
    expect(out).toContain('NOTE no column "item payment block"; the columns are: Supplier | Journal Entry | Amount (CoCode Crcy); other columns it can show are in its settings ({"do":"press","id":"btnPersonalisation"}).');
  });
  test("the driver: rows past the drawn ones are scrolled to and read, and the note on the hidden column stays", async () => {
    const o = await openFiori(ORDER_EN, "display");
    const g = smartGrid(30, 10);
    o.world.controls = [g.smart, g.settings, g.table];
    o.world.draw = () => {};
    const out = await o.driver.look({ compact: true, id: "TableItems", rows: { from: 0, to: 29 }, cols: ["Journal Entry", "Item Payment Block"] });
    expect(out).toContain('NOTE not displayed: "Item Payment Block"');
    expect(out.split("\n").filter((l) => /^ {2}row \d+[: ]/.test(l))).toHaveLength(30);
    expect(out).not.toContain("NOTE rows 0-29");
  });
});

// ---- the order of the rows

describe("a table says the order of its rows", () => {
  test("from its binding's sorters, by the column's title; in the page view and in a read by rows", () => {
    const g = smartGrid(3, 3, [{ sPath: "AccountingDocument", bDescending: true }]);
    installPage([g.smart, g.settings, g.table]);
    expect(ui5Look({ compact: true })).toContain("(3 rows; sorted by Journal Entry descending)");
    expect(ui5Look({ compact: true, id: "TableItems", rows: { from: 0, to: 1 } })).toContain("(3 rows, 3 drawn; sorted by Journal Entry descending; rows 0-1 here)");
  });
  test("a sorter of a property no column shows is named by the property; no sorter, nothing said", () => {
    const g = smartGrid(3, 3, [{ sPath: "PostingDate", bDescending: false }]);
    installPage([g.smart, g.settings, g.table]);
    expect(ui5Look({ compact: true })).toContain("(3 rows; sorted by PostingDate ascending)");
    removePage();
    const h = smartGrid(3, 3);
    installPage([h.smart, h.settings, h.table]);
    expect(ui5Look({ compact: true })).not.toContain("sorted by");
  });
  test("a responsive table: its ODataListBinding's aSorters, the column found by its p13n data", () => {
    const { table, items } = growing(5, 5, [{ sPath: "PostingDate", bDescending: true }]);
    installPage([table, ...items()]);
    expect(ui5Look({ compact: true })).toContain("(5 rows; sorted by Posting Date descending)");
  });
});

// ---- growing lists: 20 rows at a time

/** A growing responsive table of `n` rows that has loaded `loaded`, and loads `page` more when asked (its "More"). */
function growing(n: number, loaded: number, sorters: { sPath: string; bDescending: boolean }[] = [], page = 20, delegate = true, late = 0) {
  let count = loaded;
  const asked: number[] = [];
  // A page that comes `late` ticks after it is asked for (a V4 model: idle does not see the request).
  let due: { at: number; to: number } | null = null;
  let ticks = 0;
  const tick = () => {
    ticks++;
    if (due && ticks >= due.at) {
      count = due.to;
      due = null;
    }
  };
  const col = (key: string, title: string) => ({ getId: () => `app--${key}`, getVisible: () => true, getHeader: () => ({ getText: () => title }), data: (k: string) => (k === "p13nData" ? { columnKey: key } : undefined) });
  const columns = [col("MaterialDocument", "Material Document"), col("PostingDate", "Posting Date")];
  const cache: FakeControl[] = [];
  const table = new FakeControl({
    type: "sap.m.Table",
    id: "app--responsiveTable",
    isA: ["sap.m.Table", "sap.m.ListBase"],
    methods: {
      getColumns: () => columns,
      getItems: () => itemsNow(),
      getGrowing: () => true,
      getBinding: ((k: string) => (k === "items" ? { getLength: () => n, aSorters: sorters } : undefined)) as never,
    },
  });
  if (delegate)
    table._oGrowingDelegate = {
      requestNewPage: () => {
        asked.push(count);
        if (late) due = { at: ticks + late, to: Math.min(n, count + page) };
        else count = Math.min(n, count + page);
      },
    };
  const itemsNow = (): FakeControl[] => {
    for (let i = cache.length; i < count; i++) {
      const cells = [`50000${String(i).padStart(5, "0")}`, `12/${String((i % 28) + 1).padStart(2, "0")}/2026`].map((t, c) => ({ getDomRef: () => new FakeEl(`g${i}-${c}`), getText: () => t }));
      const it = new FakeControl({ type: "sap.m.ColumnListItem", id: `app--responsiveTable-__clone${i}`, isA: ["sap.m.ColumnListItem", "sap.m.ListItemBase"], parent: table, methods: { getCells: () => cells, getType: () => "Navigation" } });
      (it.dom as FakeEl).parentElement = table.dom;
      cache.push(it);
    }
    return cache.slice(0, count);
  };
  return { table, items: itemsNow, asked, tick };
}

async function openGrowing(g: ReturnType<typeof growing>) {
  const o = await openFiori(ORDER_EN, "display");
  Object.defineProperty(o.world, "controls", { get: () => [g.table, ...g.items()], set: () => {}, configurable: true });
  o.world.draw = () => {};
  return o;
}

const rowNumbers = (out: string) => out.split("\n").flatMap((l) => (/^ {2}row (\d+) /.exec(l) ? [Number(/^ {2}row (\d+) /.exec(l)?.[1])] : []));

describe("a growing list: a read past its loaded rows loads them", () => {
  test("rows 0-60 of 74, 20 loaded: the next pages are asked for, then the rows are read, with no note to scroll", async () => {
    const g = growing(74, 20);
    const o = await openGrowing(g);
    const out = await o.driver.look({ compact: true, id: "responsiveTable", rows: { from: 0, to: 60 } });
    expect(rowNumbers(out)).toEqual(Array.from({ length: 61 }, (_, i) => i));
    expect(out).not.toContain("to load more");
    expect(g.asked).toEqual([20, 40, 60]);
    expect(out).toContain("(74 rows, 74 loaded; rows 0-60 here)");
  });
  test("a range past the end reads to the last row", async () => {
    const g = growing(24, 20);
    const o = await openGrowing(g);
    const out = await o.driver.look({ compact: true, id: "responsiveTable", rows: { from: 20, to: 30 } });
    expect(rowNumbers(out)).toEqual([20, 21, 22, 23]);
    expect(out).not.toContain("NOTE");
  });
  test("more than 120 rows: 120 are loaded and read, and the answer says how to read on", async () => {
    const g = growing(300, 20);
    const o = await openGrowing(g);
    const out = await o.driver.look({ compact: true, id: "responsiveTable", rows: { from: 0, to: 299 } });
    expect(rowNumbers(out)).toHaveLength(120);
    expect(out).toContain('NOTE 120 rows at most per read: {"id":"responsiveTable","rows":"120-239"} loads and reads on.');
    expect(g.asked.length).toBe(5);
  });
  test("a list that loads 100 at a time: a read of 300 rows answers 120, never more", async () => {
    const g = growing(300, 100, [], 100);
    const o = await openGrowing(g);
    const out = await o.driver.look({ compact: true, id: "responsiveTable", rows: { from: 0, to: 299 } });
    expect(rowNumbers(out)).toEqual(Array.from({ length: 120 }, (_, i) => i));
    expect(out).toContain('NOTE 120 rows at most per read: {"id":"responsiveTable","rows":"120-239"} loads and reads on.');
    expect(g.asked).toEqual([100]);
  });
  test("a list that does not say how to load more keeps the note to scroll", async () => {
    const g = growing(74, 20, [], 20, false);
    const o = await openGrowing(g);
    const out = await o.driver.look({ compact: true, id: "responsiveTable", rows: { from: 0, to: 60 } });
    expect(out).toContain("NOTE rows 0-60: the page has loaded rows 0-19 of 74; to load more, scroll to the end of the list");
    expect(rowNumbers(out)).toHaveLength(20);
  });
  test("review of #228: a page that comes after idle (a V4 model) is waited for, and read", async () => {
    const g = growing(74, 20, [], 20, true, 3);
    const o = await openGrowing(g);
    (o.driver as unknown as { page: { waitForTimeout: () => Promise<void> } }).page.waitForTimeout = async () => g.tick();
    const out = await o.driver.look({ compact: true, id: "responsiveTable", rows: { from: 0, to: 60 } });
    expect(rowNumbers(out)).toEqual(Array.from({ length: 61 }, (_, i) => i));
    expect(out).not.toContain("to load more");
    expect(g.asked).toEqual([20, 40, 60]);
  });
  test("review of #228: a page that never comes: the wait ends, and the note to load more stays", async () => {
    const g = growing(74, 20, [], 20, true, 1000);
    const o = await openGrowing(g);
    let waits = 0;
    (o.driver as unknown as { page: { waitForTimeout: () => Promise<void> } }).page.waitForTimeout = async () => {
      waits++;
      g.tick();
    };
    const out = await o.driver.look({ compact: true, id: "responsiveTable", rows: { from: 0, to: 60 } });
    expect(rowNumbers(out)).toHaveLength(20);
    expect(out).toContain("NOTE rows 0-60: the page has loaded rows 0-19 of 74; to load more");
    expect(g.asked).toEqual([20]);
    expect(waits).toBeLessThanOrEqual(20);
  });
  test("a read within the loaded rows asks for nothing", async () => {
    const g = growing(74, 20);
    const o = await openGrowing(g);
    await o.driver.look({ compact: true, id: "responsiveTable", rows: { from: 0, to: 10 } });
    expect(g.asked).toEqual([]);
  });
  test('"grow" is the look\'s own: no action of the agent names it', () => {
    expect(() => normalizeAction({ do: "grow", id: "responsiveTable" })).toThrow();
    const g = growing(74, 20);
    installPage([g.table, ...g.items()]);
    expect(ui5Control({ handle: "responsiveTable", op: "grow" }).status).toBe("DONE");
    expect(g.asked).toEqual([20]);
  });
});
