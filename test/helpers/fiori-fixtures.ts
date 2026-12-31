/**
 * A very small stand-in for SAPUI5 and the DOM, enough for the in-page
 * functions of src/surfaces/fiori/page/look.ts to run under bun test. Synthetic: no SAP data.
 */

type Props = Record<string, unknown>;

export class FakeEl {
  attrs = new Map<string, string>();
  parentElement: FakeEl | null = null;
  scrollHeight = 0;
  clientHeight = 0;
  clientWidth = 0;
  offsetWidth = 100;
  innerText = "";
  classList = { contains: (_: string) => false };
  constructor(
    public id: string,
    public tag = "div",
  ) {}
  get tagName() {
    return this.tag.toUpperCase();
  }
  getBoundingClientRect() {
    return { width: 100, height: 20, top: 10, left: 10, bottom: 30, right: 110 };
  }
  checkVisibility() {
    return true;
  }
  hasAttribute(n: string) {
    return this.attrs.has(n);
  }
  getAttribute(n: string) {
    return this.attrs.get(n) ?? null;
  }
  setAttribute(n: string, v: string) {
    this.attrs.set(n, v);
  }
  removeAttribute(n: string) {
    this.attrs.delete(n);
  }
  matches(sel: string) {
    return sel.split(",").some((s) => s.trim() === this.tag);
  }
  closest(_sel?: string): FakeEl | null {
    return null;
  }
  querySelector(_sel?: string): FakeEl | null {
    return null;
  }
  querySelectorAll(_sel?: string): FakeEl[] {
    return [];
  }
}

export interface FakeSpec {
  type: string;
  id: string;
  /** Classes the control answers isA() for, besides its own. */
  isA?: string[];
  props?: Props;
  parent?: FakeControl;
  /** The aggregation of the parent this control sits in. */
  aggregation?: string;
  /** Extra methods: getLabelFor, getItems, getSelectedItem, ... */
  methods?: Record<string, (...a: never[]) => unknown>;
  handlers?: Record<string, string[]>;
  tooltip?: string;
  /** Not rendered. */
  hidden?: boolean;
  /** Parts the control renders with an id of their own ("<id>-<part>"): "vhi", its value-help icon. */
  parts?: string[];
}

export class FakeControl {
  [k: string]: unknown;
  dom: FakeEl | null;
  /** The rendered parts, by suffix. */
  part: Record<string, FakeEl> = {};
  props: Props;
  sParentAggregationName: string | undefined;
  mEventRegistry: Record<string, { fFunction: { name: string } }[]> = {};
  fired: string[] = [];
  constructor(public spec: FakeSpec) {
    this.props = { ...(spec.props ?? {}) };
    this.dom = spec.hidden ? null : new FakeEl(spec.id, /Input|Field/.test(spec.type) ? "input" : "div");
    this.dom?.setAttribute("data-sap-ui", spec.id);
    for (const p of spec.parts ?? []) if (this.dom) this.part[p] = Object.assign(new FakeEl(`${spec.id}-${p}`), { parentElement: this.dom });
    this.sParentAggregationName = spec.aggregation;
    for (const [ev, names] of Object.entries(spec.handlers ?? {})) this.mEventRegistry[ev] = names.map((name) => ({ fFunction: { name } }));
    for (const [n, f] of Object.entries(spec.methods ?? {})) this[n] = f;
  }
  getId() {
    return this.spec.id;
  }
  getMetadata() {
    return {
      getName: () => this.spec.type,
      getAllProperties: () => Object.fromEntries(Object.keys(this.props).map((k) => [k, {}])),
      getAllEvents: () => Object.fromEntries(Object.keys(this.spec.handlers ?? {}).map((k) => [k, {}])),
    };
  }
  getProperty(n: string) {
    return this.props[n];
  }
  isA(t: string) {
    return t === this.spec.type || (this.spec.isA ?? []).includes(t);
  }
  getParent() {
    return this.spec.parent ?? null;
  }
  getDomRef(suffix?: string) {
    return suffix ? (this.part[suffix] ?? null) : this.dom;
  }
  getFocusDomRef() {
    return this.dom;
  }
  getTooltip_AsString() {
    return this.spec.tooltip ?? "";
  }
  getText() {
    return this.props.text;
  }
  getTitle() {
    return this.props.title;
  }
  getSelected() {
    return this.props.selected;
  }
  getState() {
    return this.props.state;
  }
  getEditable() {
    return this.props.editable;
  }
  fireChange(p: { selectedItem?: { getText(): string } }) {
    this.fired.push(`change:${p.selectedItem?.getText() ?? ""}`);
  }
}

export const item = (key: string, text: string) => ({ getKey: () => key, getText: () => text, getEnabled: () => true });

const KEYS = ["window", "sap", "document", "innerWidth", "innerHeight", "location", "getComputedStyle", "NodeFilter"] as const;
let saved: Record<string, unknown> | undefined;

/**
 * Installs the fake page (controls in reading order) as the globals the in-page functions use. `owners`: the owner
 * component's id of a control or a component, by its id, as sap/ui/core/Component.getOwnerIdFor answers it.
 */
export function installPage(controls: FakeControl[], page: { title?: string; hash?: string; owners?: Record<string, string> } = {}): void {
  const g = globalThis as Record<string, unknown>;
  saved ??= Object.fromEntries(KEYS.map((k) => [k, g[k]]));
  const all = Object.fromEntries(controls.map((c) => [c.getId(), c]));
  const els = controls.map((c) => c.dom).filter((e): e is FakeEl => !!e);
  const Element = { registry: { all: () => all }, getElementById: (id: string) => all[id] };
  const owners = page.owners ?? {};
  const Component = { getOwnerIdFor: (o: { getId?: () => string }) => owners[o?.getId?.() ?? ""], get: (id: string) => (id in owners || Object.values(owners).includes(id) ? { getId: () => id } : undefined) };
  const modules: Record<string, unknown> = { "sap/ui/core/Element": Element, ...(page.owners ? { "sap/ui/core/Component": Component } : {}) };
  g.sap = { ui: { getCore: () => ({ byId: (id: string) => all[id] }), require: (n: unknown) => modules[String(n)], version: "0.0.0" } };
  g.document = {
    title: page.title ?? "Fixture",
    activeElement: null,
    querySelectorAll: (sel: string) => (sel === "[data-sap-ui]" ? els : sel.startsWith("[data-sap-mcp-target") ? els.filter((e) => e.hasAttribute("data-sap-mcp-target")) : []),
    getElementById: (id: string) => els.find((e) => e.id === id) ?? null,
    createTreeWalker: () => ({ nextNode: () => null }),
  };
  g.window = g;
  // A page of its own: no handles kept from another test's page (page/look.ts idsOf).
  delete g.__sapMcpIds;
  g.innerWidth = 1400;
  g.innerHeight = 900;
  g.location = { hash: page.hash ?? "#Fixture-display", search: "" };
  g.getComputedStyle = () => ({ overflowY: "visible", visibility: "visible" });
  g.NodeFilter = { SHOW_TEXT: 4 };
}

export function removePage(): void {
  const g = globalThis as Record<string, unknown>;
  for (const k of KEYS) {
    if (saved?.[k] === undefined) delete g[k];
    else g[k] = saved[k];
  }
  saved = undefined;
  delete g.__sapMcpIds;
}

/** The element the last ui5Control call marked for the driver. */
export const marked = (controls: FakeControl[]): string | undefined => {
  for (const c of controls) {
    if (c.dom?.hasAttribute("data-sap-mcp-target")) return c.getId();
    for (const p of Object.values(c.part)) if (p.hasAttribute("data-sap-mcp-target")) return p.id;
  }
  return undefined;
};

/**
 * A sap.ui.table.TreeTable whose rows are bound to a model with a name ("h>/nodes"): its rows answer
 * getBindingContext("h") only, as UI5 does (getBindingContext() asks the default model; GitHub #137). `n` nodes,
 * `shown` drawn from firstVisibleRow. The rows are controls of the page too (`rows()`), as UI5 registers them.
 */
export function namedModelTreeTable(id: string, n = 8, shown = 5, via: "getBindingContext" | "getRowBindingContext" = "getBindingContext") {
  let first = 0;
  const columns = ["Node", "Amount"].map((t) => ({ getVisible: () => true, getLabel: () => ({ getText: () => t }) }));
  const cell = (cid: string, text: string) => ({ getDomRef: () => new FakeEl(cid), getText: () => text });
  const ctx = (k: number) => ({ getPath: () => `/nodes/${k}`, getObject: () => ({ node: k }) });
  const slots = Array.from({ length: shown }, (_, i) => i);
  const rowOf = (i: number) =>
    new FakeControl({
      type: "sap.ui.table.Row",
      id: `${id}-rows-row${i}`,
      methods: {
        getIndex: () => first + i,
        // UI5's Row answers getRowBindingContext() for the rows' own model; the fallback asks the model by its name.
        ...(via === "getRowBindingContext"
          ? { getRowBindingContext: (() => (first + i < n ? ctx(first + i) : null)) as never, getBindingContext: (() => undefined) as never }
          : { getBindingContext: ((model?: string) => (model === "h" && first + i < n ? ctx(first + i) : undefined)) as never }),
        getCells: () => [cell(`${id}-c${i}a`, `Node ${first + i}`), cell(`${id}-c${i}b`, `${first + i + 1}.00 EUR`)],
      },
    });
  const rows = slots.map(rowOf);
  const table = new FakeControl({
    type: "sap.ui.table.TreeTable",
    id,
    isA: ["sap.ui.table.Table", "sap.ui.table.TreeTable"],
    methods: {
      getColumns: () => columns,
      getRows: () => rows,
      getFirstVisibleRow: () => first,
      setFirstVisibleRow: ((v: number) => {
        first = Math.max(0, Math.min(v, n - shown));
      }) as never,
      getBindingInfo: ((k: string) => (k === "rows" ? { model: "h", path: "/nodes" } : undefined)) as never,
      getBinding: ((k: string) => (k === "rows" ? { getLength: () => n } : undefined)) as never,
      getSelectionMode: () => "MultiToggle",
      isIndexSelected: () => false,
    },
  });
  for (const r of rows) r.spec.parent = table;
  return { table, rows, first: () => first };
}
