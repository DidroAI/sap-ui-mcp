/**
 * A synthetic Fiori list page with one table, its own Settings button and UI5's settings dialog, for the driver's
 * in-page functions (fiori-fixtures) and the real Fiori driver (fiori-tabs launchpadWorld): a V2 smart table or a V4
 * table (sap.ui.mdc.Table). The control tree is laid out as real SAPUI5 builds it (read on SAPUI5 1.71, 1.108, 1.120,
 * 1.136 and 1.154, scripts/dev/fiori-columns-real-ui5.test.ts): the dialog is a dependent of the inner table, through
 * a sap.m.p13n.Popup from 1.110 on; 1.71 keeps a sap.m.P13nDialog outside the tree, named by the smart table's id.
 * A click does what UI5 does: Settings opens the dialog, a row's box ticks it, OK shows the ticked columns and, on a
 * table that keeps its settings on the server, posts them (`posts`). Synthetic titles and ids; no SAP data.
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
   * How UI5 builds the dialog: "popup" (sap.m.p13n.Popup, 1.110 and later), "dialog" (a plain Dialog, 1.108), "p13n"
   * (sap.m.P13nDialog, 1.71). "other": a dialog of classes this server does not know (an app's own settings).
   */
  dialog?: "popup" | "dialog" | "p13n" | "other";
  /** The V4 table's persistence provider: its mode ("Auto", "Global", "Transient"); with `vm`, a variant management beside it. */
  provider?: string;
  vm?: boolean;
  /** No Settings button (useTablePersonalisation off). */
  noSettings?: boolean;
  /** The columns the settings offer, and how many of them are shown at first. */
  titles?: string[];
  shown?: number;
}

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
  const rowId = (i: number) => `${flavour === "p13n" ? "__table0" : "__panel0-innerSelectionPanelTable"}-${i}`;
  const ids = flavour === "popup" ? { dlg: "__popup2-dialog", ok: "__popup2-confirmBtn", cancel: "__popup2-cancelBtn" } : flavour === "dialog" ? { dlg: "__dialog0", ok: "__button6", cancel: "__button7" } : { dlg: `${outerId}-persoController-P13nDialog`, ok: `${outerId}-persoController-P13nDialog-ok`, cancel: `${outerId}-persoController-P13nDialog-cancel` };
  const open = () => {
    ticked.clear();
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
    const container = flavour === "p13n" ? dlg : new FakeControl({ type: flavour === "other" ? "z.app.Settings" : "sap.m.p13n.Container", id: "__container3", parent: dlg });
    const panel = new FakeControl({ type: flavour === "p13n" ? "sap.m.P13nColumnsPanel" : flavour === "other" ? "z.app.ColumnsPanel" : "sap.m.p13n.SelectionPanel", id: "__panel0", parent: container, props: { title: "Columns" } });
    const rows: FakeControl[] = [];
    const list = new FakeControl({
      type: "sap.m.Table",
      id: rowId(0).replace(/-0$/, ""),
      isA: ["sap.m.Table", "sap.m.ListBase"],
      parent: panel,
      methods: { getMode: () => "MultiSelect", getItems: (() => rows) as never, getColumns: () => [], getBinding: ((k: string) => (k === "items" ? { getLength: () => titles.length } : undefined)) as never },
    });
    // Shown columns first, then the others by title, as UI5 lists them.
    const order = [...shown, ...titles.filter((t) => !shown.includes(t)).sort()];
    order.forEach((t, i) => {
      // A row's title: a Label in a box (sap.m.p13n), or a Text (P13nColumnsPanel).
      const label = { getText: () => t };
      const cells = flavour === "p13n" ? [label] : [{ getItems: () => [label] }, { getItems: () => [{}] }];
      const row = new FakeControl({ type: "sap.m.ColumnListItem", id: rowId(i), isA: ["sap.m.ColumnListItem", "sap.m.ListItemBase"], parent: list, parts: ["selectMulti"], methods: { getCells: (() => cells) as never, getSelected: () => ticked.has(t), getType: () => "Active" } });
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
    for (const c of dialog) controls.splice(controls.indexOf(c), 1);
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
  return { ...world, controls, popups, posts, state, shown, open, ids: { ...ids, table: tableId, outer: outerId, button: buttonId, save: saveView.getId(), row: (title: string) => dialog.find((c) => (c as unknown as { title?: string }).title === title)?.getId() ?? "" } };
}
