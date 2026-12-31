/**
 * A Web Dynpro app in memory for the SDK, record and replay tests (SAP-61 stage 5): a display app of test orders,
 * /ZTEST/ORDER, as the page reader (page.ts) would give it. Its views are made by the real view (view.ts) and its
 * actions judged by the real judge (assess.ts), so the guard is the one the surface has. Synthetic: no SAP data.
 *
 *   initial screen   Order (f4: a value help popup to search and pick), Continue
 *   display          Edit (Ctrl+E), Refresh; Order, Customer, Net Value; tabs General Data | Items; the items tree
 *   an unknown order stays on the initial screen with "E: Order <n> does not exist"
 */
import { WDA_NAME } from "../../src/guard/action.js";
import { type Action, ActionError, type Assessment, type Driver, type LookOptions, type SessionInfo, type Surface, type SurfaceName } from "../../src/core/types.js";
import { assessWda } from "../../src/surfaces/webdynpro/assess.js";
import type { WdaFacts } from "../../src/surfaces/webdynpro/facts.js";
import type { WdaControl, WdaPage, WdaRow } from "../../src/surfaces/webdynpro/page.js";
import { wdaControlView, wdaFind, wdaView } from "../../src/surfaces/webdynpro/view.js";

export const APP = "/ZTEST/ORDER";
const INIT = "fpm_ovp_component./ztest/order:page_initial";
const INIT_FORM = "fpm_form_uibb_gl2./ztest/order.fpm_form_uibb_gl2_/ztest/wdcc_init_00_:v_form";
const OTHER_FORM = "fpm_form_uibb_gl2./ztest/order.fpm_form_uibb_gl2_/ztest/wdcc_ref_00_:v_form";
const HEAD = "fpm_ovp_component./ztest/order:page_header";
const FORM = "fpm_form_uibb_gl2./ztest/order.fpm_form_uibb_gl2_/ztest/wdcc_order_00_:v_form";
const TREE = "fpm_tree_uibb./ztest/order.fpm_tree_uibb_/ztest/wdcc_items_00_:v_tree";
const VH = "wdr_f4_elementary.wdr_f4_elementary";

/** The stable ids of the app's controls, whole. */
export const SID = {
  order: `${INIT_FORM}.inp_order`,
  reference: `${OTHER_FORM}.inp_order`,
  go: `${INIT}.fpm_ca_footer_toolbar_init_fpm_leave_initial_screen_1`,
  search: `${VH}:v_search.inp_vbeln`,
  find: `${VH}:v_search.btn_go`,
  result: `${VH}:v_result.tbl_result`,
  edit: `${HEAD}.fpm_ca_toolbar_element_id_2`,
  refresh: `${HEAD}.fpm_ca_toolbar_element_id_37`,
  shown: `${FORM}.inp_order`,
  customer: `${FORM}.inp_customer`,
  net: `${FORM}.fgl2_5e7a0c3d9b2f4e61a08c7d4220ac4711.1`,
  tabs: "fpm_ovp_component./ztest/order:page_content.panel_stack_1",
  items: `${TREE}.dynamic_table`,
} as const;

export interface TestOrder {
  customer: string;
  net: string;
  items: { item: string; quantity: string; parts?: string[] }[];
}

export class FakeWda implements Surface {
  readonly name: SurfaceName = "webdynpro";
  info: SessionInfo = { id: "fake:wda", surface: "webdynpro", system: "ZTS", client: "100", where: "fake Web Dynpro tab", transaction: APP, title: "Display Test Order" };
  orders = new Map<string, TestOrder>([
    ["4711", { customer: "Test Customer A", net: "1,250.00", items: [{ item: "Vehicle 1", quantity: "1", parts: ["Pallet 10", "Pallet 20"] }] }],
    ["4712", { customer: "Test Customer B", net: "80.00", items: [{ item: "Vehicle 1", quantity: "2" }] }],
  ]);
  screen: "initial" | "display" = "initial";
  order = "";
  shown = "";
  tab = 0;
  /** The value help popup on show, with what was searched. */
  vh: { search: string; hits: string[] } | undefined;
  message: { type: string; text: string } | undefined;
  editing = false;
  /** Another field of the initial screen whose stable id ends as the order's does ("inp_order"): its handle is longer then. */
  clash = false;
  /** Every action the driver ran, with the id it was given. */
  acts: Action[] = [];

  private title(): string {
    return this.screen === "initial" ? "Display Test Order" : `${this.editing ? "Change" : "Display"} Test Order ${this.shown}`;
  }

  facts(): WdaFacts {
    return { wda: true, app: APP, config: "", title: this.title(), language: "EN", client: "100", system: "", logon: false };
  }

  page(): WdaPage {
    let n = 0;
    const c = (kind: WdaControl["kind"], sid: string, label: string, states: string[] = [], more: Partial<WdaControl> = {}): WdaControl => ({ sid, dom: `WD${(++n).toString(16).toUpperCase().padStart(2, "0")}`, kind, label, states, ...more });
    const msg = this.message ? [c("message", "", this.message.type, [], { value: this.message.text })] : [];
    if (this.screen === "initial") {
      const main = [
        c("section", "", "Select Order"),
        c("field", SID.order, "Order", ["edit", "f4"], { value: this.order }),
        ...(this.clash ? [c("field", SID.reference, "Reference Order", ["edit"], { value: "" })] : []),
        c("button", SID.go, "Continue", ["emphasized"]),
        ...msg,
      ];
      const windows = [{ name: "main", title: "", controls: main }];
      if (this.vh) {
        const rows: WdaRow[] = this.vh.hits.map((o, i) => ({ index: i, cells: [o, this.orders.get(o)?.customer ?? ""] }));
        windows.push({
          name: "popup1",
          title: "Search: Order",
          controls: [
            c("field", SID.search, "Order Number", ["edit"], { value: this.vh.search }),
            c("button", SID.find, "Go"),
            c("table", SID.result, "Results", [], { table: { cols: ["Order", "Customer"], rows, total: rows.length, first: 0, visible: 10, tree: false } }),
            c("button", "", "OK"),
            c("button", "", "Cancel"),
          ],
        });
      }
      return { windows, ms: 1 };
    }
    const o = this.orders.get(this.shown) as TestOrder;
    const rows: WdaRow[] = [];
    for (const it of o.items) {
      rows.push({ index: rows.length, cells: [it.item, it.quantity, ""], level: 0, ...(it.parts ? { open: true } : {}) });
      for (const p of it.parts ?? []) rows.push({ index: rows.length, cells: [p, "1", ""], level: 1 });
    }
    const main = [
      c("button", SID.edit, "Edit", ["Ctrl+E"]),
      c("button", SID.refresh, "Refresh"),
      c("tabs", SID.tabs, "", [], { options: ["General Data", "Items"], selected: this.tab }),
      ...(this.tab === 0
        ? [
            c("section", "", "General Data"),
            c("field", SID.shown, "Order", ["read-only"], { value: this.shown }),
            c("field", SID.customer, "Customer", ["read-only"], { value: o.customer }),
            c("field", SID.net, "Net Value", ["read-only"], { value: o.net }),
          ]
        : [c("tree", SID.items, "All Items", [], { table: { cols: ["Item", "Quantity", "Note"], rows, total: rows.length, first: 0, visible: 10, tree: true } })]),
      ...msg,
    ];
    return { windows: [{ name: "main", title: "", controls: main }], ms: 1 };
  }

  view(compact = true): string {
    return wdaView(this.facts(), this.page(), { compact, system: "ZTS (100)" });
  }

  private run(a: Action): string {
    this.acts.push(a);
    if (a.do === "open") {
      const app = String(a.app ?? "").toUpperCase();
      if (!WDA_NAME.test(app)) throw new ActionError(`no application ${app}`);
      if (app !== APP) throw new ActionError(`application ${app} does not exist`);
      Object.assign(this, { screen: "initial", order: "", shown: "", tab: 0, vh: undefined, message: undefined, editing: false });
      return `opened ${app}`;
    }
    const { c, id } = wdaFind(this.page(), String(a.id ?? ""));
    this.message = undefined;
    if (a.do === "set") {
      if (!c.states.includes("edit")) throw new ActionError(`${id} is read-only`);
      if (c.sid === SID.order) this.order = String(a.value ?? "");
      else if (c.sid === SID.search && this.vh) this.vh.search = String(a.value ?? "");
      return `set ${id}`;
    }
    if (a.do === "f4" && c.sid === SID.order) {
      this.vh = { search: "", hits: [] };
      return `f4 ${id}`;
    }
    if ((a.do === "select" || a.do === "press") && c.sid === SID.result && this.vh) {
      const hit = this.vh.hits[Number(a.row)];
      if (hit === undefined) throw new ActionError(`no row ${String(a.row)}`);
      this.order = hit;
      this.vh = undefined;
      return `selected row ${String(a.row)} of ${id}`;
    }
    if (a.do === "select" && c.sid === SID.tabs) {
      const i = (c.options ?? []).findIndex((x) => x.toLowerCase() === String(a.value ?? "").toLowerCase());
      if (i < 0) throw new ActionError(`no tab ${String(a.value)}`);
      this.tab = i;
      return `tab ${c.options?.[i]}`;
    }
    if (a.do !== "press") throw new ActionError(`cannot ${a.do} ${id}`);
    if (c.sid === SID.find && this.vh) {
      const want = this.vh.search.replace(/\*$/, "");
      this.vh.hits = [...this.orders.keys()].filter((o) => o.startsWith(want));
      return `pressed ${id}`;
    }
    if (!c.sid && this.vh) {
      this.vh = undefined;
      return `pressed ${id}`;
    }
    if (c.sid === SID.go) {
      if (this.orders.has(this.order)) {
        this.screen = "display";
        this.shown = this.order;
        this.tab = 0;
      } else this.message = { type: "E", text: `Order ${this.order} does not exist` };
      return `pressed ${id}`;
    }
    if (c.sid === SID.edit) {
      this.editing = true;
      return `pressed ${id}`;
    }
    if (c.sid === SID.refresh) return `pressed ${id}`;
    throw new ActionError(`cannot press ${id}`);
  }

  driver(): Driver {
    const self = this;
    return {
      get info() {
        return self.info;
      },
      refresh: async () => {
        self.info = { ...self.info, transaction: APP, title: self.title() };
        return { ...self.info };
      },
      valid: async () => true,
      look: async (o: LookOptions) => (o.id ? wdaControlView(self.page(), o.id, o.rows) : self.view(o.compact ?? true)),
      assess: async (a): Promise<Assessment> => assessWda(a, self.page(), { language: "EN", app: APP, title: self.title() }),
      act: async (a) => self.run(a),
      screenshot: async () => Buffer.from("png"),
      close: async () => {},
    };
  }

  async discover(): Promise<SessionInfo[]> {
    return [{ ...this.info }];
  }
  async open(): Promise<Driver> {
    return this.driver();
  }
  async doctor() {
    return [];
  }
}
