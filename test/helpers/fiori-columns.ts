/**
 * A synthetic Fiori list page with one table, its own Settings button and UI5's settings dialog, for the driver's
 * in-page functions (fiori-fixtures) and the real Fiori driver (fiori-tabs launchpadWorld): a V2 smart table or a V4
 * table (sap.ui.mdc.Table). The control tree is laid out as real SAPUI5 builds it (read on SAPUI5 1.71, 1.84, 1.96,
 * 1.108, 1.120, 1.136 and 1.154, scripts/dev/fiori-columns-real-ui5.test.ts): the dialog is a dependent of the inner
 * table, through a sap.m.p13n.Popup from 1.110 on; 1.71 and 1.84 keep a sap.m.P13nDialog outside the tree, named by
 * the smart table's id. A click does what UI5 does: Settings opens the dialog, a row's box ticks it, OK shows the
 * ticked columns and, on a table that keeps its settings on the server, posts them (`posts`). `search` filters the
 * dialog's list as its search field does. chartPage: a V2 smart chart and its settings dialog, which hangs on a
 * wrapper outside the tree. Synthetic titles and ids; no SAP data.
 */
import { FakeControl, type FakeEl } from "./fiori-fixtures.js";
import { launchpadWorld } from "./fiori-tabs.js";

export interface TablePage {
  /** "smart": a V2 smart table; "mdc": a V4 table. */
  kind?: "smart" | "mdc";
  /**
   * Where UI5 keeps the table's settings: "view" (variant management: the user saves the view), "page" (nowhere but
   * the page), "server" (saved for the user as they change: a smart table with a persistency key and no variant
   * management; a V4 table with a persistence provider and no variant management).
   */
  keeps?: "view" | "page" | "server";
  /**
   * How UI5 builds the dialog: "popup" (sap.m.p13n.Popup, 1.110 and later), "dialog" (a plain Dialog around a
   * sap.m.p13n.Container, 1.108), "wrapper" (a plain Dialog around a sap.ui.mdc.p13n.panels.Wrapper, 1.96), "p13n"
   * (sap.m.P13nDialog, 1.71 and 1.84). "other": a dialog of classes this server does not know (an app's own settings).
   */
  dialog?: Flavour | "other";
  /** The V4 table's persistence provider: its mode ("Auto", "Global", "Transient"); with `vm`, a variant management beside it. */
  provider?: string;
  vm?: boolean;
  /** No Settings button (useTablePersonalisation off). */
  noSettings?: boolean;
  /** The columns the settings offer, and how many of them are shown at first. */
  titles?: string[];
  shown?: number;
}

export type Flavour = "popup" | "dialog" | "wrapper" | "p13n";

/** What a real settings dialog reads as (SAPUI5 1.120, a smart table): its tabs and its panel's words between the title and the buttons. */
const DIALOG_TEXT = "View Settings Reset Columns Sort Filter Group Search Show Selected Select All OK Cancel";

export const TITLES = ["Journal Entry", "Customer", "Company Code", "Amount", "Accounting Clerk", "Assignment", "Days in Arrears", "Disc. 1 Arrears", "Due Net (Symbol)", "Item Payment Block", "Net Due Date"];

const APP = "fin::sap.suite.ui.generic.template.ListReport.view.ListReport::Items--";

export function tablePage(o: TablePage = {}) {
  const kind = o.kind ?? "smart";
  const keeps = o.keeps ?? "view";
  const flavour = o.dialog ?? "popup";
  const titles = o.titles ?? TITLES;
  const shown = titles.slice(0, o.shown ?? 4);
  const posts: string[] = [];
  const state = { modified: false };
  const controls: FakeControl[] = [];
  const popups: FakeControl[] = [];

  // ---- The page: the table, its outer control and its Settings button.
  const outerId = kind === "smart" ? `${APP}listReport` : `${APP}fe::table::Items::LineItem`;
  const tableId = kind === "smart" ? `${APP}responsiveTable` : `${outerId}-innerTable`;
  const buttonId = kind === "smart" ? `${outerId}-btnPersonalisation` : `${outerId}-settings`;
  const outer = new FakeControl(
    kind === "smart"
      ? {
          type: "sap.ui.comp.smarttable.SmartTable",
          id: outerId,
          props: { header: "Items" },
          methods: { getUseVariantManagement: () => keeps === "view", getPersistencyKey: () => (keeps === "page" ? "" : "pk1"), getUseTablePersonalisation: () => !o.noSettings, getTable: (() => table) as never },
        }
      : { type: "sap.ui.mdc.Table", id: outerId, props: { header: "Items" }, methods: {} },
  );
  const cell = (id: string, text: string) => ({ getDomRef: () => ({ id, getBoundingClientRect: () => ({ width: 80, height: 20, top: 10, left: 10, bottom: 30, right: 90 }) }), getText: () => text });
  const items: FakeControl[] = [];
  const table: FakeControl = new FakeControl({
    type: "sap.m.Table",
    id: tableId,
    isA: ["sap.m.Table", "sap.m.ListBase"],
    parent: outer,
    props: { text: "" },
    methods: {
      getColumns: () => shown.map((t) => ({ getId: () => `${tableId}-${t.replace(/\W+/g, "")}`, getVisible: () => true, getHeader: () => ({ getText: () => t }), isPopin: () => false, isHidden: () => false })),
      getItems: () => items,
      getMode: () => "None",
      getBinding: ((k: string) => (k === "items" ? { getLength: () => 2 } : undefined)) as never,
    },
  });
  for (let i = 0; i < 2; i++)
    items.push(new FakeControl({ type: "sap.m.ColumnListItem", id: `${tableId}-__clone${i}`, isA: ["sap.m.ColumnListItem", "sap.m.ListItemBase"], parent: table, methods: { getCells: (() => shown.map((t, c) => cell(`c${i}-${c}`, `${t} ${i + 1}`))) as never, getType: () => "Inactive", getSelected: () => false } }));
  const button = new FakeControl({ type: "sap.m.OverflowToolbarButton", id: buttonId, isA: ["sap.m.Button"], parent: outer, props: { text: "Settings", icon: "sap-icon://action-settings", enabled: true, type: "Transparent" } });
  // The view's own Save, as variant management draws it: a write, whatever the table's settings do.
  const saveView = new FakeControl({ type: "sap.m.Button", id: `${outerId}-variant-vm-mainsave`, isA: ["sap.m.Button"], parent: outer, props: { text: "Save", enabled: true, type: "Emphasized" } });
  controls.push(outer, ...(o.noSettings ? [] : [button]), ...(keeps === "view" ? [saveView] : []), table, ...items);
  if (kind === "mdc") {
    const ref = (type: string, id: string, methods: Record<string, () => unknown>) => new FakeControl({ type, id, hidden: true, methods: methods as never });
    if (keeps === "view" || o.vm) controls.push(ref("sap.ui.fl.variants.VariantManagement", `${outerId}::VM`, { getFor: () => [outerId] }));
    const mode = o.provider ?? (keeps === "server" ? "Auto" : undefined);
    if (mode) controls.push(ref("sap.m.p13n.PersistenceProvider", `${APP}pp`, { getFor: () => [outerId], getMode: () => mode }));
  }

  // ---- UI5's settings dialog, built when the button is pressed.
  let dialog: FakeControl[] = [];
  const ticked = new Set<string>();
  const rowId = (i: number) => `${flavour === "p13n" ? "__table0" : flavour === "wrapper" ? "__item4-__clone20-__view0-innerListViewTable" : "__panel0-innerSelectionPanelTable"}-${i}`;
  const ids =
    flavour === "popup"
      ? { dlg: "__popup2-dialog", ok: "__popup2-confirmBtn", cancel: "__popup2-cancelBtn" }
      : flavour === "dialog" || flavour === "wrapper" || flavour === "other"
        ? { dlg: "__dialog0", ok: "__button6", cancel: "__button7" }
        : { dlg: `${outerId}-persoController-P13nDialog`, ok: `${outerId}-persoController-P13nDialog-ok`, cancel: `${outerId}-persoController-P13nDialog-cancel` };
  /** What the dialog's search field holds: its list shows the rows whose title has it. */
  let searched = "";
  const listed = (t: string) => t.toLowerCase().includes(searched.toLowerCase());
  const open = () => {
    ticked.clear();
    searched = "";
    for (const t of shown) ticked.add(t);
    const buttons: FakeControl[] = [];
    const content: FakeControl[] = [];
    const popup = flavour === "popup" ? new FakeControl({ type: "sap.m.p13n.Popup", id: "__popup2", hidden: true, parent: table }) : undefined;
    const dlg = new FakeControl({
      type: flavour === "p13n" ? "sap.m.P13nDialog" : "sap.m.Dialog",
      id: ids.dlg,
      isA: ["sap.m.Dialog"],
      ...(flavour === "p13n" ? {} : { parent: popup ?? table }),
      props: { title: "View Settings" },
      methods: { isOpen: () => true, getButtons: (() => buttons) as never, getContent: (() => content) as never },
    });
    (dlg.dom as { innerText: string }).innerText = DIALOG_TEXT;
    const container = flavour === "p13n" ? dlg : new FakeControl({ type: flavour === "other" ? "z.app.Settings" : flavour === "wrapper" ? "sap.ui.mdc.p13n.panels.Wrapper" : "sap.m.p13n.Container", id: "__container3", parent: dlg });
    const panel = new FakeControl({
      type: flavour === "p13n" ? "sap.m.P13nColumnsPanel" : flavour === "other" ? "z.app.ColumnsPanel" : flavour === "wrapper" ? "sap.ui.mdc.p13n.panels.ListView" : "sap.m.p13n.SelectionPanel",
      id: "__panel0",
      parent: container,
      props: { title: "Columns" },
    });
    const rows: FakeControl[] = [];
    // A search filters the list's binding (sap.m.p13n, sap.ui.mdc.p13n: the rows it hides are not in the list); the
    // older P13nColumnsPanel keeps every row and hides those the search leaves out.
    const binding = { getLength: () => (flavour === "p13n" ? rows.length : rows.filter((r) => listed((r as unknown as { title: string }).title)).length), getPath: () => "/items", getModel: () => ({ getProperty: () => rows.map(() => ({})) }) };
    const list = new FakeControl({
      type: "sap.m.Table",
      id: rowId(0).replace(/-0$/, ""),
      isA: ["sap.m.Table", "sap.m.ListBase"],
      parent: panel,
      methods: { getMode: () => "MultiSelect", getItems: (() => (flavour === "p13n" ? rows : rows.filter((r) => listed((r as unknown as { title: string }).title)))) as never, getColumns: () => [], getBinding: ((k: string) => (k === "items" ? binding : undefined)) as never },
    });
    // Shown columns first, then the others by title, as UI5 lists them.
    const order = [...shown, ...titles.filter((t) => !shown.includes(t)).sort()];
    order.forEach((t, i) => {
      // A row's title: a Label in a box (sap.m.p13n), or a Text (P13nColumnsPanel).
      const label = { getText: () => t };
      const cells = flavour === "p13n" ? [label] : [{ getItems: () => [label] }, { getItems: () => [{}] }];
      const row = new FakeControl({ type: "sap.m.ColumnListItem", id: rowId(i), isA: ["sap.m.ColumnListItem", "sap.m.ListItemBase"], parent: list, parts: ["selectMulti"], methods: { getCells: (() => cells) as never, getSelected: () => ticked.has(t), getType: () => "Active", getVisible: () => listed(t) } });
      (row as unknown as { getModeControl: () => unknown }).getModeControl = () => ({ getDomRef: () => row.part.selectMulti });
      (row as unknown as { title: string }).title = t;
      rows.push(row);
    });
    const btn = (id: string, text: string, type: string) => new FakeControl({ type: "sap.m.Button", id, isA: ["sap.m.Button"], parent: dlg, aggregation: "buttons", props: { text, type, enabled: true } });
    buttons.push(btn(ids.ok, "OK", "Emphasized"), btn(ids.cancel, "Cancel", "Default"));
    if (container !== dlg) content.push(container);
    dialog = [...(popup ? [popup] : []), dlg, ...(container !== dlg ? [container] : []), panel, list, ...rows, ...buttons];
    controls.push(...dialog);
    popups.push(dlg);
  };
  const close = () => {
    for (const c of dialog) if (controls.includes(c)) controls.splice(controls.indexOf(c), 1);
    popups.length = 0;
    dialog = [];
  };
  const click = (id: string, _el: FakeEl | undefined) => {
    if (id === buttonId && !dialog.length) return open();
    const row = dialog.find((c) => c.getId() === id && c.isA("sap.m.ColumnListItem")) as (FakeControl & { title?: string }) | undefined;
    if (row?.title) return void (ticked.has(row.title) ? ticked.delete(row.title) : ticked.add(row.title));
    if (id === ids.cancel) return close();
    if (id !== ids.ok) return;
    const before = shown.join("|");
    for (const t of titles) if (ticked.has(t) && !shown.includes(t)) shown.push(t);
    for (const t of [...shown]) if (!ticked.has(t)) shown.splice(shown.indexOf(t), 1);
    if (shown.join("|") !== before) {
      // As real SAPUI5 does (1.71 to 1.154): a table that keeps its settings on the server posts them at once.
      if (keeps === "server") posts.push(kind === "smart" ? "POST /sap/bc/lrep/variants/" : "POST /sap/bc/lrep/changes/");
      else if (keeps === "view") state.modified = true;
    }
    close();
  };
  const world = launchpadWorld(controls, { popups, click });
  /** A search typed in the open dialog's search field: its list shows the rows whose title holds the text. */
  const search = (text: string) => {
    searched = text;
    for (const c of dialog) {
      const t = (c as unknown as { title?: string }).title;
      if (t === undefined) continue;
      const at = controls.indexOf(c);
      // The newer panels take a filtered row out of the list (and off the page); the old one keeps it, hidden.
      if (flavour !== "p13n" && !listed(t) && at >= 0) controls.splice(at, 1);
      else if (flavour !== "p13n" && listed(t) && at < 0) controls.push(c);
    }
  };
  return { ...world, controls, popups, posts, state, shown, open, search, ids: { ...ids, table: tableId, outer: outerId, button: buttonId, save: saveView.getId(), row: (title: string) => dialog.find((c) => (c as unknown as { title?: string }).title === title)?.getId() ?? "" } };
}

/**
 * A V2 smart chart with its Settings button and its settings dialog open, as real SAPUI5 builds it (read on 1.71 to
 * 1.154): the dialog hangs on a sap.ui.comp.personalization.ChartWrapper, which stands outside the tree and names the
 * smart chart's inner chart; 1.71 and 1.84 keep a sap.m.P13nDialog outside the tree, named by the smart chart's id.
 * `keeps` as for a table: a smart chart with a persistency key and no variant management saves its settings at once.
 * `owner` "other": the same dialog hung on a control this server does not know.
 */
export function chartPage(o: { keeps?: "view" | "page" | "server"; dialog?: Flavour; owner?: "chart" | "other" } = {}) {
  const keeps = o.keeps ?? "view";
  const flavour = o.dialog ?? "popup";
  const chartId = `${APP}chart`;
  const smart = new FakeControl({ type: "sap.ui.comp.smartchart.SmartChart", id: chartId, props: { header: "Items" }, methods: { getUseVariantManagement: () => keeps === "view", getPersistencyKey: () => (keeps === "page" ? "" : "pkc") } });
  const inner = new FakeControl({ type: "sap.chart.Chart", id: "__chart0", parent: smart });
  const button = new FakeControl({ type: "sap.m.OverflowToolbarButton", id: `${chartId}-btnPersonalisation`, isA: ["sap.m.Button"], parent: smart, props: { text: "Settings", icon: "sap-icon://action-settings", enabled: true, type: "Transparent" } });
  const wrapper =
    o.owner === "other"
      ? new FakeControl({ type: "z.app.SettingsHolder", id: "__holder6", hidden: true })
      : new FakeControl({ type: "sap.ui.comp.personalization.ChartWrapper", id: "__wrapper6", hidden: true, methods: { getChartObject: (() => inner) as never } });
  const old = flavour === "p13n";
  const base = old ? `${o.owner === "other" ? "z-settings" : chartId}-persoController-P13nDialog` : "";
  const ids = flavour === "popup" ? { dlg: "__popup6-dialog", ok: "__popup6-confirmBtn", cancel: "__popup6-cancelBtn" } : old ? { dlg: base, ok: `${base}-ok`, cancel: `${base}-cancel` } : { dlg: "__dialog0", ok: "__button4", cancel: "__button5" };
  const popup = flavour === "popup" ? new FakeControl({ type: "sap.m.p13n.Popup", id: "__popup6", hidden: true, parent: wrapper }) : undefined;
  const buttons: FakeControl[] = [];
  const content: FakeControl[] = [];
  const dlg = new FakeControl({
    type: old ? "sap.m.P13nDialog" : "sap.m.Dialog",
    id: ids.dlg,
    isA: ["sap.m.Dialog"],
    ...(old ? {} : { parent: popup ?? wrapper }),
    props: { title: "View Settings" },
    methods: { isOpen: () => true, getButtons: (() => buttons) as never, getContent: (() => content) as never },
  });
  // The dialog's text as the real one reads: its tabs and the fields of its chart panel.
  (dlg.dom as { innerText: string }).innerText = "View Settings Reset Chart Sort Filter Dimensions Customer Field Layout Option Measures Amount OK Cancel";
  const container = old ? undefined : new FakeControl({ type: flavour === "wrapper" ? "sap.ui.mdc.p13n.panels.Wrapper" : "sap.m.p13n.Container", id: "__container2", parent: dlg });
  if (container) content.push(container);
  const btn = (id: string, text: string, type: string) => new FakeControl({ type: "sap.m.Button", id, isA: ["sap.m.Button"], parent: dlg, aggregation: "buttons", props: { text, type, enabled: true } });
  buttons.push(btn(ids.ok, "OK", "Emphasized"), btn(ids.cancel, "Cancel", "Default"));
  const controls = [smart, inner, button, wrapper, ...(popup ? [popup] : []), dlg, ...(container ? [container] : []), ...buttons];
  const world = launchpadWorld(controls, { popups: [dlg] });
  return { ...world, controls, ids: { ...ids, chart: chartId, button: button.getId() } };
}
