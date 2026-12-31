/**
 * SAP-234: recording a person in a Fiori app. The page's listeners (surfaces/fiori/person.ts) note each click, pick and value;
 * here a fake page hands those notes over as the listeners would, and a fake launchpad app answers as surfaces/fiori/page/look.ts
 * writes the full view. The recording finds its controls again by the stable targets of SAP-51 (handle, class, label,
 * popup, a row by its cells), proposes checks at Stop (SAP-225), masks listed values (SAP-43), and replays through the
 * guard: PREPARED at a save with writes off. Synthetic, no SAP data.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { policyFromEnv } from "../../src/guard/guard.js";
import { resetMasker, useMasker } from "../../src/mask/mask.js";
import { type Action, ActionError, type Assessment, type Driver, type LookOptions, type ObservedStep, type ODataAnswer, type ODataBinding, type SessionInfo, type Surface } from "../../src/core/types.js";
import { actionOf, FioriPersonWatch, launchpadOpen, type PageEvent } from "../../src/surfaces/fiori/person.js";
import { assessAction } from "../../src/surfaces/fiori/risk.js";
import { fioriHandle } from "../../src/view/fiori-screen.js";
import { Ledger, type LedgerEntry, ledgerLine, mayHaveWritten } from "../../src/act/ledger.js";
import { replayCommand } from "../../src/cli/record.js";
import type { SaveBefore } from "../../src/record/odata-proof.js";
import { readReceipt } from "../../src/record/receipts.js";
import { parseTest, type SapTest, serializeTest } from "../../src/view/format.js";
import { fioriSuccess } from "../../src/record/propose.js";
import { hints, Recorder, stepLine } from "../../src/record/recorder.js";
import { replay } from "../../src/record/replay.js";
import { fioriGrid } from "../../src/record/rows.js";
import { locate, parseScreen } from "../../src/view/screen.js";

const APP = "Order-manage";
const ORIGIN = "https://fiori.example.com";
const SERVICE = "/sap/opu/odata/sap/ZORDERS_SRV";
/** A synthetic V2 service of orders, keyed by their number. */
const ORDERS_METADATA = `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="1.0" xmlns:edmx="http://schemas.microsoft.com/ado/2007/06/edmx" xmlns:m="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata">
 <edmx:DataServices m:DataServiceVersion="2.0">
  <Schema Namespace="ZORDERS_SRV" xmlns="http://schemas.microsoft.com/ado/2008/09/edm">
   <EntityType Name="Order"><Key><PropertyRef Name="OrderId"/></Key><Property Name="OrderId" Type="Edm.String"/><Property Name="Note" Type="Edm.String"/><Property Name="Customer" Type="Edm.String"/></EntityType>
   <EntityContainer Name="ZORDERS_SRV_Entities" m:IsDefaultEntityContainer="true">
    <EntitySet Name="Orders" EntityType="ZORDERS_SRV.Order"/>
    <FunctionImport Name="ReleaseOrder" ReturnType="ZORDERS_SRV.Order" EntitySet="Orders" m:HttpMethod="GET"/>
   </EntityContainer>
  </Schema>
 </edmx:DataServices>
</edmx:Edmx>`;
const L = "app.orders::List--";
const O = "app.orders::Object--";

/**
 * A launchpad home with a tile, and the app #Order-manage: a filter (Order, Customer with a value help, Status, a
 * checkbox whose id UI5 generates, Go), a list of orders whose rows have generated ids, and an order's page with a
 * Note and a Save button (generated id). `base` is where UI5's numbers start on this load. Judged by the real rules.
 */
class OrdersFiori implements Surface {
  readonly name = "fiori" as const;
  base = 100;
  page: "home" | "list" | "object" = "home";
  dialog = false;
  order = "";
  customer = "";
  typed = "";
  status = "Open";
  blocked = false;
  note = "";
  /** A toast goes after some seconds, as UI5's MessageToast does (about 3 s). */
  toastMs = 3000;
  private shown = { text: "", at: 0 };
  get toast(): string {
    return Date.now() - this.shown.at < this.toastMs ? this.shown.text : "";
  }
  set toast(text: string) {
    this.shown = { text, at: Date.now() };
  }
  opened = "";
  saved = 0;
  /**
   * The orders as SAP keeps them (SAP-245): what an OData read gives. A Save writes the note here; opening an order
   * shows its note from here.
   */
  backend: Record<string, { Note: string; Customer: string }> = { "4500001": { Note: "", Customer: "C1" }, "4500002": { Note: "", Customer: "C2" } };
  /** A draft app: while an order is edited, the page shows its draft (IsActiveEntity=false), the order itself after a Save. */
  drafts = false;
  inDraft = false;
  /** A draft of an order SAP does not have yet (its HasActiveEntity false), in a draft app. */
  newDraft = false;
  /** After a Save the page shows the note as a text, not as a field (a draft app's display mode). */
  displayAfterSave = false;
  private displaying = false;
  /** Every OData request the tab sent. */
  odata: string[] = [];
  /** What the page says of a control's binding instead (a control bound to no OData model, another service). */
  bindingOf: ((id: string) => ODataBinding | { why: string }) | undefined;
  rows = [
    { o: "4500001", c: "C1" },
    { o: "4500002", c: "C2" },
  ];
  acts: Action[] = [];

  private n = (k: number) => this.base + k;
  private rowId = (i: number) => `${L}list-__clone${this.n(10 + i)}`;
  get info(): SessionInfo {
    const transaction = this.page === "home" ? "Shell-home" : APP;
    return { id: "fake:orders", surface: "fiori", system: "ZTS", client: "100", where: "fake tab", transaction, title: "Orders", url: `${ORIGIN}/sap/bc/ui2/flp?sap-client=100#${transaction}` };
  }

  view(): string {
    const head = `FIORI  ${this.info.transaction}  system ZTS/100  user TESTER`;
    if (this.page === "home") return [head, "PAGE Home (#Shell-home)", `sap.m.GenericTile id=__tile${this.n(1)} header="Manage Orders"`].join("\n");
    if (this.page === "object")
      return [
        head,
        `PAGE Order ${this.opened} (#${APP}&/Order('${this.opened}'))`,
        this.displaying ? `sap.m.Text id=${O}NoteText "Note": text="${this.note}"` : `sap.m.Input id=${O}Note "Note": value="${this.note}"`,
        `sap.m.Text id=${O}Customer "Customer": text="${this.rows.find((r) => r.o === this.opened)?.c ?? ""}"`,
        `sap.m.Button id=__button${this.n(7)} text="Save"`,
        ...(this.toast ? [`TOAST "${this.toast}"`] : []),
      ].join("\n");
    return [
      head,
      `PAGE Manage Orders (#${APP}?sap-xapp-state=AB12&/)`,
      `sap.m.Input id=${L}Order "Order": value="${this.order}"`,
      `sap.m.Input id=${L}Customer "Customer": value="${this.customer}" (f4)`,
      `sap.m.Select id=${L}Status "Status": = "${this.status}"`,
      `sap.m.CheckBox id=__box${this.n(4)} text="Blocked only" ${this.blocked ? "[x] checked" : "[ ] unchecked"}`,
      `sap.m.Button id=${L}btnGo text="Go"`,
      `sap.m.Table id=${L}list "Orders": columns: Order | Customer (${this.rows.length} rows)`,
      ...this.rows.map((r, i) => `  sap.m.ColumnListItem id=${this.rowId(i)} row: ${r.o} | ${r.c}${i === 0 ? "  (press a row to open it; its links: sap_look with the row's id)" : ""}`),
      ...(this.dialog
        ? [`POPUP sap.m.Dialog id=__dialog${this.n(2)} "Select Customer": title="Select Customer"`, `  sap.m.Input id=__input${this.n(5)} "Customer": value="${this.typed}"`, `  sap.m.Button id=__dialog${this.n(2)}-ok text="OK"`]
        : []),
    ].join("\n");
  }

  look(o: LookOptions): string {
    if (!o.id) return this.view();
    if (o.id !== "list" && o.id !== `${L}list`) throw new ActionError(`No control ${o.id} on this screen.`);
    const from = o.rows?.from ?? 0;
    const rows = o.rows ? this.rows.slice(from, Math.min(o.rows.to, this.rows.length - 1) + 1).map((r, i) => `  row ${from + i} #__clone${this.n(10 + from + i)}: ${r.o} | ${r.c}`) : [];
    return [`Table #list columns: Order | Customer (${this.rows.length} rows, ${this.rows.length} loaded${rows.length ? `; rows ${from}-${from + rows.length - 1} here` : ""})`, ...rows].join("\n");
  }

  /** What an action does: the person's hands and the server's are the same here. */
  run(a: Action): string {
    this.acts.push(a);
    this.toast = "";
    const id = String(a.id ?? "");
    if (a.do === "open") {
      Object.assign(this, { page: "list", dialog: false, order: "", customer: "", typed: "", status: "Open", blocked: false, note: "", opened: "" });
      return `open ${String(a.app)}`;
    }
    if (a.do === "key") {
      if (a.key === "Escape") this.dialog = false;
      return `key ${String(a.key)}`;
    }
    if (typeof a.row === "number" && (id === "list" || id === `${L}list`)) {
      const r = this.rows[a.row];
      if (!r) throw new ActionError(`list has ${this.rows.length} rows`);
      Object.assign(this, { page: "object", opened: r.o, note: this.backend[r.o]?.Note ?? "", displaying: false });
      return `press row ${a.row}`;
    }
    const c = locate(parseScreen(this.view()), id)?.control;
    if (!c) throw new ActionError(`No control ${id} on this screen.`);
    if (c.type === "GenericTile") this.page = "list";
    else if (a.do === "f4") this.dialog = true;
    else if (a.do === "set" && c.window !== "main") this.typed = String(a.value);
    else if (a.do === "set" && c.label === "Order") this.order = String(a.value);
    else if (a.do === "set" && c.label === "Customer") this.customer = String(a.value);
    else if (a.do === "set" && c.label === "Note") Object.assign(this, { note: String(a.value), inDraft: this.drafts });
    else if (a.do === "combo") this.status = String(a.value);
    else if (a.do === "check") this.blocked = a.value === true;
    else if (c.label === "OK") Object.assign(this, { customer: this.typed, dialog: false });
    else if (c.label === "Go") {
      /* the list is the one shown */
    } else if (c.type === "row") {
      const o = this.rows[Number(/__clone(\d+)$/.exec(c.id)?.[1]) - this.n(10)]?.o ?? "";
      Object.assign(this, { page: "object", opened: o, note: this.backend[o]?.Note ?? "", displaying: false });
    } else if (c.label === "Save") {
      this.saved++;
      this.toast = `Order ${this.opened} saved`;
      const kept = this.backend[this.opened];
      if (kept) kept.Note = this.note;
      this.inDraft = false;
      this.displaying = this.displayAfterSave;
    } else throw new ActionError(`cannot ${a.do} ${id}`);
    return `${a.do} ${c.id}`;
  }

  /** The object the order page binds its fields to: the order, or its draft while it is edited in a draft app. */
  private objectPath(): string {
    return this.drafts ? `/Orders(OrderId='${this.opened}',IsActiveEntity=${this.inDraft ? "false" : "true"})` : `/Orders('${this.opened}')`;
  }

  /** The page's binding of a control (surfaces/fiori/binding.ts reads it from UI5): the note field or its text, the customer. */
  binding(id: string): ODataBinding | { why: string } {
    if (this.bindingOf) return this.bindingOf(id);
    if (this.page !== "object") return { why: "bound to no OData model" };
    const property = id === `${O}Note` || id === `${O}NoteText` ? "Note" : id === `${O}Customer` ? "Customer" : undefined;
    return property ? { service: `${SERVICE}/`, path: this.objectPath(), property } : { why: "bound to no OData model" };
  }

  /** The tab's OData read: the service's $metadata, an order (or its draft) by key. */
  serve(url: string): ODataAnswer {
    this.odata.push(url);
    const u = new URL(url);
    const json = (status: number, body: unknown): ODataAnswer => ({ status, statusText: status === 200 ? "OK" : "Not Found", type: "application/json", body: JSON.stringify(body) });
    if (u.origin !== ORIGIN || u.searchParams.get("sap-client") !== "100") return json(400, { error: { message: { value: "wrong origin or client" } } });
    const path = decodeURIComponent(u.pathname);
    if (path === `${SERVICE}/$metadata`) return { status: 200, statusText: "OK", type: "application/xml", body: ORDERS_METADATA };
    // The draft being edited (V2 and V4 draft services): its values as typed, whether SAP has the order itself.
    const draft = /^\/sap\/opu\/odata\/sap\/ZORDERS_SRV\/Orders\(OrderId='(\d+)',IsActiveEntity=false\)(\/SiblingEntity)?$/.exec(path);
    if (draft && this.inDraft && draft[1] === this.opened) {
      if (!draft[2]) return json(200, { d: { OrderId: draft[1], Note: this.note, Customer: this.backend[draft[1] as string]?.Customer ?? "", IsActiveEntity: false, HasActiveEntity: !this.newDraft } });
      const kept = this.newDraft ? undefined : this.backend[draft[1] as string];
      if (kept) return json(200, { d: { OrderId: draft[1], ...kept, IsActiveEntity: true, HasActiveEntity: false } });
    }
    const key = /^\/sap\/opu\/odata\/sap\/ZORDERS_SRV\/Orders\((?:'(\d+)'|OrderId='(\d+)',IsActiveEntity=true)\)$/.exec(path);
    const o = key?.[1] ?? key?.[2];
    const kept = o ? this.backend[o] : undefined;
    if (o && kept) return json(200, { d: { __metadata: { uri: `${ORIGIN}${SERVICE}/Orders('${o}')` }, OrderId: o, ...kept } });
    return json(404, { error: { code: "/IWBEP/CM_MGW_RT/020", message: { lang: "en", value: "Resource not found for segment 'Orders'" } } });
  }

  /** The facts the page gives of the control an action names, as the Fiori rules read them. */
  judge(a: Action): Assessment {
    if (a.do === "open" || a.do === "key") return assessAction(a, undefined);
    if (typeof a.row === "number") return { risk: "navigate", reason: "a row of the list" };
    const c = locate(parseScreen(this.view()), String(a.id))?.control;
    const judged = assessAction(a, c && { type: c.ui5 ?? "", id: c.id, text: c.label }, { language: "EN" });
    return c && c.id !== a.id ? { ...judged, resolved: c.id, named: true } : judged;
  }

  /** The page's notes, for the watch to take. */
  notes: PageEvent[] = [];
  /** The watch of a person recording, while one runs. */
  watch: FioriPersonWatch | undefined;
  /** Steps the recorder is still taking. */
  taking = 0;

  driver(): Driver {
    const self = this;
    return {
      get info() {
        return self.info;
      },
      refresh: async () => self.info,
      valid: async () => true,
      look: async (o: LookOptions) => self.look(o),
      assess: async (a: Action) => self.judge(a),
      act: async (a: Action) => self.run(a),
      screenshot: async () => Buffer.from(""),
      close: async () => {},
      odataGet: async (url: string) => self.serve(url),
      odataBinding: async (id: string) => self.binding(id),
      watchPerson: async (busy: () => boolean, on: (s: ObservedStep) => void | Promise<void>) => {
        const w = (self.watch = new FioriPersonWatch(
          {
            take: async () => self.notes.splice(0),
            look: async () => self.view(),
            settle: async () => {},
            rate: (action, facts) => assessAction(action, facts, { language: "EN" }),
            now: () => new Date("2026-01-02T03:04:05Z"),
            pollMs: 2,
          },
          busy,
          async (s) => {
            self.taking++;
            try {
              await on(s);
            } finally {
              self.taking--;
            }
          },
        ));
        await w.start();
        return w;
      },
    };
  }
  async discover() {
    return [{ ...this.info }];
  }
  async open() {
    return this.driver();
  }
  async doctor() {
    return [];
  }

  /** The person does `effects` on the page, which notes `events`; resolves once the recorder has them. */
  async person(events: PageEvent[], ...effects: Action[]): Promise<void> {
    for (const a of effects) this.run(a);
    this.acts = [];
    this.notes.push(...events);
    await new Promise((r) => setTimeout(r, 15));
    for (let i = 0; (this.notes.length || this.taking) && i < 400; i++) await new Promise((r) => setTimeout(r, 5));
  }
}

const off = policyFromEnv({ SAP_WRITE: "off" });
const on = policyFromEnv({ SAP_WRITE: "on" });
const dirs: string[] = [];
afterEach(async () => {
  resetMasker();
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});
async function recorder() {
  const dir = await mkdtemp(join(tmpdir(), "fiori-person-"));
  dirs.push(dir);
  return new Recorder({ dir, auto: false, by: "test", now: () => new Date("2026-01-02T03:04:05Z"), pollMs: 1 });
}

const B = (s: OrdersFiori) => (k: number) => s.base + k;
const btn = { ui5: "sap.m.Button", language: "EN" };

/** An order changed by hand: the tile, the filter with a value help, a dropdown, a checkbox, Go, a row, a note, Save. */
async function byHand(s: OrdersFiori) {
  const n = B(s);
  await s.person([{ kind: "press", id: `__tile${n(1)}`, ui5: "sap.m.GenericTile", text: "Manage Orders", label: "Manage Orders" }], { do: "press", id: `__tile${n(1)}` });
  await s.person([{ kind: "set", id: `${L}Order`, value: "4500001", ui5: "sap.m.Input" }], { do: "set", id: `${L}Order`, value: "4500001" });
  await s.person([{ kind: "f4", id: `${L}Customer`, ui5: "sap.m.Input" }], { do: "f4", id: `${L}Customer` });
  await s.person([{ kind: "set", id: `__input${n(5)}`, value: "C1", ui5: "sap.m.Input", popup: "Select Customer" }], { do: "set", id: `__input${n(5)}`, value: "C1" });
  await s.person([{ kind: "press", id: `__dialog${n(2)}-ok`, text: "OK", label: "OK", popup: "Select Customer", ...btn }], { do: "press", id: `__dialog${n(2)}-ok` });
  await s.person([{ kind: "combo", id: `${L}Status`, value: "Open", ui5: "sap.m.Select" }], { do: "combo", id: `${L}Status`, value: "Open" });
  await s.person([{ kind: "check", id: `__box${n(4)}`, value: true, ui5: "sap.m.CheckBox", text: "Blocked only", label: "Blocked only" }], { do: "check", id: `__box${n(4)}`, value: true });
  await s.person([{ kind: "press", id: `${L}btnGo`, text: "Go", label: "Go", ...btn }], { do: "press", id: `${L}btnGo` });
  await s.person([{ kind: "press", id: `${L}list-__clone${n(10)}`, ui5: "sap.m.ColumnListItem" }], { do: "press", id: `${L}list-__clone${n(10)}` });
  await s.person([{ kind: "set", id: `${O}Note`, value: "urgent", ui5: "sap.m.Input" }], { do: "set", id: `${O}Note`, value: "urgent" });
  await s.person([{ kind: "press", id: `__button${n(7)}`, text: "Save", label: "Save", buttonType: "Emphasized", ...btn }], { do: "press", id: `__button${n(7)}` });
}

async function recorded(s = new OrdersFiori(), name = "order by hand"): Promise<{ t: SapTest; r: Recorder; text: string; file: string }> {
  const r = await recorder();
  const said = await r.watch(s.driver(), s.info, name, { busy: () => false });
  expect(said).toContain("Recording a person on fiori");
  await byHand(s);
  const { test: t, text, path } = await r.stop();
  return { t, r, text, file: await readFile(path, "utf8") };
}

describe("what the page notes, as actions", () => {
  test("each kind of note is the action sap_act takes on Fiori; a password's value is never taken", () => {
    expect(actionOf({ kind: "press", id: "x" })).toEqual({ do: "press", id: "x" });
    expect(actionOf({ kind: "set", id: "x", value: "7000", enter: true })).toEqual({ do: "set", id: "x", value: "7000", enter: true });
    expect(actionOf({ kind: "set", id: "pw", password: true })).toEqual({ do: "set", id: "pw", value: "" });
    expect(actionOf({ kind: "check", id: "x", value: false })).toEqual({ do: "check", id: "x", value: false });
    expect(actionOf({ kind: "combo", id: "x", value: "Open" })).toEqual({ do: "combo", id: "x", value: "Open" });
    expect(actionOf({ kind: "f4", id: "x" })).toEqual({ do: "f4", id: "x" });
    expect(actionOf({ kind: "key", key: "Escape" })).toEqual({ do: "key", key: "Escape" });
  });

  test("the page's function holds all it uses: compiled as the package is (tsc), Playwright sends its text alone, and its listeners run", async () => {
    const ts = (await import("typescript")).default;
    const src = await readFile(new URL("../../src/surfaces/fiori/person.ts", import.meta.url), "utf8");
    const js = ts.transpileModule(src, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
    // Its text alone, as evaluate sends it: nothing of the module around it (Bun would put a module's constants in).
    const file = ts.createSourceFile("person.js", js, ts.ScriptTarget.ES2022, true);
    const decl = file.statements.find((n) => ts.isFunctionDeclaration(n) && n.name?.text === "ui5PersonEvents");
    const text = (decl?.getText(file) ?? "").replace(/^export\s+/, "");
    expect(text.startsWith("function ui5PersonEvents(")).toBe(true);
    const fn = new Function(`return (${text})`)() as (o: unknown) => { doc: string; events: unknown[] };
    const handlers: Record<string, (e: unknown) => void> = {};
    const g = globalThis as Record<string, unknown>;
    const saved = g.window;
    g.window = {
      sap: { ui: { getCore: () => ({ byId: () => null, getConfiguration: () => ({ getLanguage: () => "en" }) }), require: () => undefined } },
      addEventListener: (t: string, f: (e: unknown) => void) => void (handlers[t] = f),
      removeEventListener: () => {},
    };
    try {
      expect(fn({ op: "take" }).doc).not.toBe("");
      const target = { tagName: "DIV", getAttribute: () => null, hasAttribute: () => false, parentElement: null, ownerDocument: { activeElement: null } };
      for (const type of ["focusin", "focusout", "click", "keydown"]) expect(() => handlers[type]?.({ isTrusted: true, target, key: "Escape" })).not.toThrow();
      expect(fn({ op: "take" }).events).toEqual([{ kind: "key", key: "Escape", n: 1 }]);
    } finally {
      g.window = saved;
    }
  });

  test("before an action of the server's, the person's steps until then are handed on, each on the screen it was done on; any of them stops the action", async () => {
    const notes: PageEvent[] = [];
    const seen: ObservedStep[] = [];
    const ops: string[] = [];
    let view = "FIORI  A-b\nPAGE Before (#A-b)";
    const w = new FioriPersonWatch(
      {
        take: async (op) => (ops.push(op), notes.splice(0)),
        look: async () => (ops.push("look"), view),
        settle: async () => void ops.push("settle"),
        rate: () => ({ risk: "navigate", reason: "" }),
        pollMs: 60_000,
      },
      () => true,
      (x) => void seen.push(x),
    );
    await w.start();
    notes.push({ kind: "press", id: "a::V--btnGo", ui5: "sap.m.Button", label: "Go" });
    view = "FIORI  A-b\nPAGE After (#A-b)";
    // busy() is true: the server's call runs, and its action is about to begin (surfaces/fiori/driver.ts personAround). The
    // action was judged on the screen before the person's Go: it must not be sent.
    expect(await w.drain()).toBe(true);
    expect(seen.map((x) => [x.action, x.before?.includes("PAGE Before")])).toEqual([[{ do: "press", id: "a::V--btnGo" }, true]]);
    // Nothing since: the action may run, and nothing was read or waited for between its judgement and its input.
    ops.length = 0;
    w.served();
    expect(await w.drain()).toBe(false);
    expect(ops).toEqual(["drain"]);
    await w.stop();
  });

  test("a take still handing on the person's steps when the server's action begins: the action is not sent", async () => {
    const notes: PageEvent[] = [];
    let busy = false;
    let settled!: () => void;
    const waits = new Promise<void>((r) => (settled = r));
    const w = new FioriPersonWatch({ take: async () => notes.splice(0), look: async () => "FIORI  A-b\nPAGE P (#A-b)", settle: () => waits, rate: () => ({ risk: "navigate", reason: "" }), pollMs: 2 }, () => busy, () => {});
    await w.start();
    // A poll took the person's Delete and waits for the page; then the server's call begins.
    notes.push({ kind: "press", id: "a::V--btnDelete", ui5: "sap.m.Button", label: "Delete" });
    for (let i = 0; i < 200 && notes.length; i++) await new Promise((r) => setTimeout(r, 2));
    busy = true;
    const drained = w.drain();
    settled();
    expect(await drained).toBe(true);
    expect(await w.drain()).toBe(false);
    await w.stop();
  });

  test("a toast is a success unless it says a failure or nothing done; a document's \"No.\" is no failure", () => {
    expect(["Purchase Order No. 4500017342 created", "Order 4500001 saved", "Pedido 4500 guardado"].map(fioriSuccess)).toEqual([true, true, true]);
    expect(["Order 4500001 could not be saved", "No changes to save", "Beleg wurde nicht gesichert", "Échec de la sauvegarde", "no se pudo guardar"].map(fioriSuccess)).toEqual([false, false, false, false, false]);
  });

  test("a press on a launchpad page that opened an app is that app's open: its parameters, not the session's state", () => {
    const home = "FIORI  Shell-home  system ZTS/100\nPAGE Home (#Shell-home)";
    const app = (addr: string) => `FIORI  Order-manage  system ZTS/100\nPAGE Orders (${addr})`;
    expect(launchpadOpen(home, app("#Order-manage?sap-xapp-state=AB12&/"))).toEqual({ do: "open", app: "#Order-manage" });
    expect(launchpadOpen(home, app("#Order-manage?Plant=1710&sap-iapp-state=X&/Order('1')"))).toEqual({ do: "open", app: "#Order-manage?Plant=1710" });
    expect(launchpadOpen("FIORI  Launchpad-openFLPPage\nPAGE Space (#Launchpad-openFLPPage?pageId=P1)", app("#Order-manage"))).toEqual({ do: "open", app: "#Order-manage" });
    // Inside an app, a press that goes to another app stays a press; one that stays on a launchpad page too.
    expect(launchpadOpen(app("#Order-manage"), "FIORI  Material-display\nPAGE M (#Material-display)")).toBeUndefined();
    expect(launchpadOpen(home, "FIORI  Shell-appfinder\nPAGE Finder (#Shell-appfinder)")).toBeUndefined();
  });

  test("a control's handle: the shortest end of its id that names it alone, with no number UI5 generates", () => {
    const s = new OrdersFiori();
    s.page = "list";
    const screen = parseScreen(s.view());
    expect(fioriHandle(screen.controls, `${L}btnGo`)).toBe("btnGo");
    expect(fioriHandle(screen.controls, `${L}list`)).toBe("list");
    expect(fioriHandle(screen.controls, "__box104")).toBe("__box104");
    // A tail two controls end with is no handle: the longer one that names it alone.
    const two = parseScreen(`FIORI  X-y\nPAGE X (#X-y)\nsap.m.Button id=a::A--btnGo text="Go"\nsap.m.Button id=a::B--btnGo text="Go"`);
    expect(fioriHandle(two.controls, "a::B--btnGo")).toBe("B--btnGo");
  });

  test("a row's cells without the view's notes: a ticked box, a hint, the binding; columns under each row too", () => {
    const screen = parseScreen(
      [
        "FIORI  X-y",
        "PAGE X (#X-y)",
        `sap.m.Table id=a::L--list "Orders": columns: Order | Customer; under each row: Note (2 rows) {items:/Orders}`,
        `  sap.m.ColumnListItem id=a::L--list-__clone1 row: [x] 4500001 | C1 | urgent  (press a row to open it; its links: sap_look with the row's id) {ctx:/Orders('4500001')}`,
        `  sap.m.ColumnListItem id=a::L--list-__clone2 row: [ ] 4500002 | C2 | `,
      ].join("\n"),
    );
    const table = screen.controls.find((c) => c.id === "a::L--list");
    const g = table && fioriGrid(screen, table);
    expect(g?.titles).toEqual(["Order", "Customer", "Note"]);
    expect(g?.rows.map((r) => r.cells)).toEqual([
      ["4500001", "C1", "urgent"],
      ["4500002", "C2", ""],
    ]);
  });

  test("a table's rows as the full view shows them: its columns, each row's cells", () => {
    const s = new OrdersFiori();
    s.page = "list";
    const screen = parseScreen(s.view());
    const table = screen.controls.find((c) => c.id === `${L}list`);
    const g = table && fioriGrid(screen, table);
    expect(g?.titles).toEqual(["Order", "Customer"]);
    expect(g?.rows.map((r) => [r.n, r.cells])).toEqual([
      [0, ["4500001", "C1"]],
      [1, ["4500002", "C2"]],
    ]);
  });
});

describe("a person recording in Fiori", () => {
  test("each click, pick and value is a step a replay finds again: by handle, by class and label in its popup, a row by its cells", async () => {
    const { t, file } = await recorded();
    expect(t.recorded).toMatchObject({ surface: "fiori", actor: "person" });
    expect(t.steps.map((s) => s.action)).toEqual([
      { do: "open", app: "#Order-manage" },
      { do: "set", id: "Order", value: "4500001" },
      { do: "f4", id: "Customer" },
      { do: "set", id: "__input105", value: "C1" },
      { do: "press", id: "__dialog102-ok" },
      { do: "combo", id: "Status", value: "Open" },
      { do: "check", id: "__box104", value: true },
      { do: "press", id: "btnGo" },
      { do: "press", id: "list", row: 0 },
      { do: "set", id: "Note", value: "urgent" },
      { do: "press", id: "__button107" },
    ]);
    expect(t.steps.every((s) => s.observed)).toBe(true);
    expect(t.steps[0]?.note).toContain("recorded as the open of #Order-manage");
    expect(t.steps[1]?.target).toMatchObject({ id: `${L}Order`, type: "field", label: "Order", ui5: "sap.m.Input" });
    expect(t.steps[3]?.target).toMatchObject({ id: "__input105", label: "Customer", ui5: "sap.m.Input", popup: "Select Customer" });
    expect(t.steps[4]?.target).toMatchObject({ label: "OK", ui5: "sap.m.Button", popup: "Select Customer" });
    expect(t.steps[6]?.target).toMatchObject({ type: "checkbox", label: "Blocked only", ui5: "sap.m.CheckBox" });
    expect(t.steps[8]?.row).toEqual({ table: "list", key: { Order: "4500001", Customer: "C1" } });
    // The Save: rated a write, marked so, and the toast after it is its evidence. Advice only: the guard decides a replay.
    expect(t.steps[10]?.risk).toBe("commit");
    expect(t.steps[10]?.wrote).toBe("observed");
    expect(stepLine(t.steps[10]!, 10)).toContain("[writes]");
    // Nothing a replay could not tell apart.
    expect(hints(t).join(" ")).not.toContain("numbers anew");
    expect(parseTest(file).steps).toHaveLength(11);
  });

  test("Stop proposes checks from the last screen (SAP-225): the document number in the toast, the toast, title, app, fields", async () => {
    const { t, text } = await recorded();
    expect(text).toContain("Proposed checks");
    const said = (t.proposed ?? []).map((p) => (p.capture ? `capture ${p.capture.var} ${p.capture.pattern}` : `${p.expect?.check} ${p.expect?.id ?? ""} ${p.expect?.op} ${p.expect?.value}`));
    expect(said).toEqual(["capture order Order (\\d+)", "status  matches ^Order \\d+ saved$", "title  equals Order 4500001", "transaction  equals Order-manage", "field Note equals urgent"]);
  });

  test("the recording replays in a new session, where UI5 numbers every generated id anew: writes off, it stops PREPARED at the Save", async () => {
    const { t, r } = await recorded();
    await r.accept(t.name, "all");
    const accepted = await r.load(t.name);
    const fresh = new OrdersFiori();
    fresh.base = 300;
    const res = await replay(fresh.driver(), off, accepted, { pollMs: 1 });
    expect(res.steps.slice(0, 10).map((s) => (s.failures.length ? s.failures.join(" ") : s.outcome))).toEqual(Array(10).fill("pass"));
    expect(res.steps[10]?.outcome).toBe("prepared");
    expect(res.prepared?.step).toBe(11);
    expect(fresh.saved).toBe(0);
    // The value help's field and OK were found by class, label and popup; the row by its cells.
    expect(fresh.acts.map((a) => a.id ?? a.app)).toEqual(["#Order-manage", `${L}Order`, `${L}Customer`, "__input305", "__dialog302-ok", `${L}Status`, "__box304", `${L}btnGo`, "list", `${O}Note`]);
  });

  test("writes off, the person saves, then a verify run: passes while the save's toast shows; once it is gone, says --verify cannot see the save on Fiori", async () => {
    const { t, r } = await recorded();
    await r.accept(t.name, "all");
    const accepted = await r.load(t.name);
    const fresh = new OrdersFiori();
    fresh.base = 300;
    expect((await replay(fresh.driver(), off, accepted, { pollMs: 1 })).prepared?.step).toBe(11);
    fresh.run({ do: "press", id: "__button307" });
    expect(fresh.saved).toBe(1);
    const shown = await replay(fresh.driver(), off, accepted, { pollMs: 1, from: 11, verify: true });
    expect(shown.passed).toBe(true);
    // Some seconds later the toast is gone, and with it the only proof of the save on the page.
    fresh.toastMs = 0;
    const later = await replay(fresh.driver(), off, accepted, { pollMs: 1, from: 11, verify: true });
    expect(later.passed).toBe(false);
    const said = later.steps.at(-1)?.failures.join("\n") ?? "";
    expect(said).toContain("the toast is");
    expect(said).not.toContain("status bar");
    expect(said).toContain("--verify cannot see a save on Fiori once its toast is gone");
    expect(fresh.saved).toBe(1);
    // Without "odata" (sap_replay: OData reads are never an MCP tool's), nothing is read by OData.
    expect(fresh.odata).toEqual([]);
  });

  test("with writes on, the Save is pressed once and the accepted checks pass on the new document", async () => {
    const { t, r } = await recorded();
    await r.accept(t.name, "all");
    const fresh = new OrdersFiori();
    fresh.base = 300;
    fresh.rows = [
      { o: "4500002", c: "C2" },
      { o: "4500001", c: "C1" },
    ];
    const res = await replay(fresh.driver(), on, await r.load(t.name), { pollMs: 1 });
    expect(res.steps.map((s) => s.failures)).toEqual(Array(11).fill([]));
    expect(res.passed).toBe(true);
    expect(fresh.saved).toBe(1);
    // Row 1 now holds 4500001: the one its cells name.
    expect(fresh.opened).toBe("4500001");
  });

  test("a toast already on screen before a step is not that step's: no evidence of a write, no status kept", async () => {
    const s = new OrdersFiori();
    const n = B(s);
    Object.assign(s, { page: "object", opened: "4500001" });
    const r = await recorder();
    await r.watch(s.driver(), s.info, "two saves", { busy: () => false });
    const save = { kind: "press" as const, id: `__button${n(7)}`, text: "Save", label: "Save", ...btn };
    await s.person([save], { do: "press", id: `__button${n(7)}` });
    // The second Save shows the same toast as the first, still on screen: it may be the first one's.
    await s.person([save], { do: "press", id: `__button${n(7)}` });
    const { test: t } = await r.stop();
    expect(t.steps.map((x) => [x.risk, x.wrote, x.after?.status?.text])).toEqual([
      ["commit", "observed", "Order 4500001 saved"],
      ["commit", undefined, undefined],
    ]);
  });

  test("a toast that says the save failed is no evidence of a write, nor a success message to propose", async () => {
    const s = new OrdersFiori();
    const n = B(s);
    Object.assign(s, { page: "object", opened: "4500001" });
    const r = await recorder();
    await r.watch(s.driver(), s.info, "failed save", { busy: () => false });
    await s.person([{ kind: "press", id: `__button${n(7)}`, text: "Save", label: "Save", ...btn }], { do: "set", id: `${O}Note`, value: "x" });
    s.toast = "Order 4500001 could not be saved";
    await s.person([{ kind: "press", id: `__button${n(7)}`, text: "Save", label: "Save", ...btn }]);
    const { test: t } = await r.stop();
    expect(t.steps.at(-1)?.wrote).toBeUndefined();
    expect((t.proposed ?? []).some((p) => p.capture || p.expect?.check === "status")).toBe(false);
  });

  test("a value typed into a password field is never noted: the step types a variable a replay asks for", async () => {
    const s = new OrdersFiori();
    s.page = "object";
    s.opened = "4500001";
    const r = await recorder();
    await r.watch(s.driver(), s.info, "pw", { busy: () => false });
    await s.person([{ kind: "set", id: `${O}Note`, password: true, ui5: "sap.m.Input" }]);
    const { test: t, path } = await r.stop();
    expect(t.steps[0]?.action).toEqual({ do: "set", id: "Note", value: "${password}" });
    expect(t.variables.password).toMatchObject({ value: "", secret: true });
    expect(await readFile(path, "utf8")).not.toContain("urgent");
  });

  test("SAP_MASK_FIELDS: a listed field's value is a variable, the cell that names a row is not kept, nor in a proposed check", async () => {
    useMasker({ SAP_MASK_FIELDS: "Customer" });
    const { t, file } = await recorded();
    expect(t.steps[3]?.action).toEqual({ do: "set", id: "__input105", value: "${masked}" });
    expect(t.variables.masked).toMatchObject({ secret: true });
    expect(t.steps[8]?.row?.key).toEqual({ Order: "4500001" });
    expect(file).not.toContain('"C1"');
    expect(JSON.stringify(t.proposed ?? [])).not.toContain("C1");
  });

  test("a click faster than the screen's read: its control is found by what the page said of it, a field with no label of its own is said", async () => {
    const s = new OrdersFiori();
    const n = B(s);
    s.page = "list";
    const r = await recorder();
    await r.watch(s.driver(), s.info, "fast", { busy: () => false });
    // The value help opened, typed in and closed between two reads: its field and OK were never on a screen read.
    s.run({ do: "f4", id: `${L}Customer` });
    s.run({ do: "set", id: `__input${n(5)}`, value: "C1" });
    s.run({ do: "press", id: `__dialog${n(2)}-ok` });
    await s.person([
      { kind: "f4", id: `${L}Customer`, ui5: "sap.m.Input" },
      { kind: "set", id: `__input${n(5)}`, value: "C1", ui5: "sap.m.Input", popup: "Select Customer" },
      { kind: "press", id: `__dialog${n(2)}-ok`, text: "OK", label: "OK", popup: "Select Customer", ...btn },
    ]);
    const { test: t } = await r.stop();
    expect(t.steps[2]?.target).toEqual({ id: "__dialog102-ok", type: "button", label: "OK", ui5: "sap.m.Button", popup: "Select Customer" });
    expect(t.steps[1]?.target).toBeUndefined();
    expect(hints(t).join(" ")).toContain("Step 2 acts on an id UI5 numbers anew on each load, on a control that was not in view when recorded");
  });

  test("while the server acts on the session nothing is taken; the person's steps after it are kept, on the screen it left", async () => {
    const s = new OrdersFiori();
    s.page = "list";
    const r = await recorder();
    let busy = false;
    await r.watch(s.driver(), s.info, "mixed", { busy: () => busy });
    // The server opens the value help (the page notes none of its input: surfaces/fiori/driver.ts tells it, person-chrome.test.ts),
    // and says when its action is done, as the driver does.
    busy = true;
    await s.watch?.drain();
    s.run({ do: "f4", id: `${L}Customer` });
    s.watch?.served();
    await new Promise((res) => setTimeout(res, 20));
    busy = false;
    // The person types in the dialog right after: kept, and its field found on the screen the server left.
    await s.person([{ kind: "set", id: "__input105", value: "C2", ui5: "sap.m.Input", popup: "Select Customer" }], { do: "set", id: "__input105", value: "C2" });
    const { test: t } = await r.stop();
    expect(t.steps.map((x) => x.action)).toEqual([{ do: "set", id: "__input105", value: "C2" }]);
    expect(t.steps[0]?.target).toMatchObject({ label: "Customer", popup: "Select Customer" });
  });

  test("Web Dynpro still cannot be watched, and says so", async () => {
    const s = new OrdersFiori();
    const r = await recorder();
    const d = s.driver();
    delete (d as { watchPerson?: unknown }).watchPerson;
    await expect(r.watch(d, { ...s.info, surface: "webdynpro" }, "x", { busy: () => false })).rejects.toThrow("this session is Web Dynpro.");
  });
});

describe("replay --verify reads a person's Fiori save back by OData once its toast is gone (SAP-245)", () => {
  /**
   * The recording accepted, replayed with writes off to PREPARED at the Save, as the CLI does (it reads by OData what SAP
   * has of the values set, before the Save), then the person's Save; `after` runs then.
   */
  async function savedByHand(setup: (s: OrdersFiori) => void = () => {}, after: (s: OrdersFiori) => void = (s) => s.run({ do: "press", id: "__button307" }), change: (t: SapTest) => void = () => {}, variables?: Record<string, string>) {
    const { t, r } = await recorded();
    await r.accept(t.name, "all");
    const accepted = await r.load(t.name);
    change(accepted);
    const fresh = new OrdersFiori();
    fresh.base = 300;
    setup(fresh);
    const run = await replay(fresh.driver(), off, accepted, { pollMs: 1, odata: true, ...(variables ? { variables } : {}) });
    const prepared = run.prepared;
    expect(prepared?.step, JSON.stringify(run.aborted ?? run.steps.flatMap((x) => x.failures))).toBe(11);
    const readBefore = paths(fresh);
    after(fresh);
    // Minutes later: the toast is gone.
    fresh.toastMs = 0;
    fresh.acts = [];
    fresh.odata = [];
    return { accepted, fresh, before: prepared?.before, readBefore };
  }
  const paths = (s: OrdersFiori) => s.odata.map((u) => decodeURIComponent(new URL(u).pathname));
  const verify = (s: OrdersFiori, t: SapTest, before: SaveBefore | undefined, policy = off, variables?: Record<string, string>) =>
    // As the CLI's --verify: a failure leaves the page as it is.
    replay(s.driver(), policy, t, { pollMs: 1, from: 11, verify: true, odata: true, leaveOnFailure: false, ...(before ? { saveBefore: before } : {}), ...(variables ? { variables } : {}) });

  test("passes once the toast is gone, with writes off and on: GETs of $metadata and the order, nothing sent to the page", async () => {
    for (const policy of [off, on]) {
      const { accepted, fresh, before, readBefore } = await savedByHand();
      // At the PREPARED stop: the order as SAP has it, before the Save.
      expect(readBefore).toEqual([`${SERVICE}/$metadata`, `${SERVICE}/Orders('4500001')`]);
      expect(before).toEqual({ "10": { was: "other", set: expect.stringMatching(/^[0-9a-f]{16}$/), object: expect.stringMatching(/^[0-9a-f]{16}$/) } });
      expect(JSON.stringify(before)).not.toContain("urgent");
      const res = await verify(fresh, accepted, before, policy);
      const last = res.steps.at(-1);
      expect(last?.failures).toEqual([]);
      expect(res.passed).toBe(true);
      expect(last?.passed.join("\n")).toContain('saved, as OData reads it now: Note = "urgent" (step 10)');
      // The toast's checks and capture are not read: it is gone.
      expect(last?.warnings.join("\n")).toContain("the toast is gone");
      expect(paths(fresh)).toEqual([`${SERVICE}/$metadata`, `${SERVICE}/Orders('4500001')`]);
      expect(fresh.acts).toEqual([]);
      expect(fresh.saved).toBe(1);
    }
  });

  test("a value SAP holds otherwise fails the step and says what OData has", async () => {
    const { accepted, fresh, before } = await savedByHand();
    // Changed again after the person's save (by someone else, or the app): SAP has another note now.
    (fresh.backend["4500001"] as { Note: string }).Note = "later";
    const res = await verify(fresh, accepted, before);
    expect(res.passed).toBe(false);
    const last = res.steps.at(-1);
    expect(last?.outcome).toBe("fail");
    expect(last?.failures.join("\n")).toContain('OData has Note = "later", step 10 set "urgent"');
    expect(last?.missed).toContainEqual({ expected: 'Note = "urgent"', actual: 'Note = "later"' });
    expect(last?.failures.join("\n")).not.toContain("toast is gone");
  });

  test("not saved: the order as SAP has it does not hold the value, so the step fails", async () => {
    const { accepted, fresh, before } = await savedByHand(undefined, () => {});
    const res = await verify(fresh, accepted, before);
    expect(res.passed).toBe(false);
    expect(res.steps.at(-1)?.failures.join("\n")).toContain('OData has Note = "", step 10 set "urgent"');
    expect(fresh.saved).toBe(0);
  });

  test("a draft app before the save: the page shows the draft, nothing is read, never a pass", async () => {
    const { accepted, fresh, before } = await savedByHand((s) => (s.drafts = true), () => {});
    expect(before?.["10"]?.was).toBe("other");
    const res = await verify(fresh, accepted, before);
    expect(res.passed).toBe(false);
    const said = res.steps.at(-1)?.failures.join("\n") ?? "";
    expect(said).toContain("--verify cannot see a save on Fiori once its toast is gone");
    expect(said).toContain("the page shows a draft (IsActiveEntity=false): not saved yet");
    expect(fresh.odata).toEqual([]);
  });

  test("a draft app after the save: the order itself is read, the field found by its label on the display page", async () => {
    const { accepted, fresh, before, readBefore } = await savedByHand((s) => Object.assign(s, { drafts: true, displayAfterSave: true }));
    // Before the Save: the draft (does SAP have the order itself?), then the order itself, through the draft's SiblingEntity.
    const draft = `${SERVICE}/Orders(OrderId='4500001',IsActiveEntity=false)`;
    expect(readBefore).toEqual([`${SERVICE}/$metadata`, draft, `${draft}/SiblingEntity`]);
    expect(before?.["10"]?.was).toBe("other");
    expect(fresh.view()).toContain(`${O}NoteText "Note"`);
    // This page shows the note under another id than its field had (a SmartField keeps its own): the accepted check of
    // the field is left out here, the OData read finds the text by its label.
    const save = accepted.steps[10] as SapTest["steps"][number];
    save.expect = (save.expect ?? []).filter((c) => c.check !== "field");
    const res = await verify(fresh, accepted, before);
    expect(res.steps.at(-1)?.failures).toEqual([]);
    expect(res.passed).toBe(true);
    expect(paths(fresh)).toEqual([`${SERVICE}/$metadata`, `${SERVICE}/Orders(OrderId='4500001',IsActiveEntity=true)`]);
  });

  test("an order SAP does not have, a control bound to no OData model, a read the guard refuses: not proven, never a pass", async () => {
    const cases: [string, (s: OrdersFiori) => void, RegExp, typeof off][] = [
      ["no such order", (s) => delete s.backend["4500001"], /OData could not show it: .*SAP answered 404 Not Found: Resource not found for segment 'Orders'/, off],
      ["no binding", (s) => (s.bindingOf = () => ({ why: "bound to no OData model" })), /OData could not show it: Note: bound to no OData model/, off],
      [
        "a function import as the object",
        (s) => (s.bindingOf = () => ({ service: `${SERVICE}/`, path: "/ReleaseOrder", property: "Note" })),
        /OData could not show it: .*ReleaseOrder is a function or action import of this service/,
        on,
      ],
      ["a system SAP_ALLOW_SYSTEMS leaves out", () => {}, /OData could not show it: .*SAP_ALLOW_SYSTEMS/, policyFromEnv({ SAP_WRITE: "off", SAP_ALLOW_SYSTEMS: "PRD" })],
    ];
    for (const [what, change, why, policy] of cases) {
      const { accepted, fresh, before } = await savedByHand();
      change(fresh);
      const res = await verify(fresh, accepted, before, policy);
      const said = res.steps.at(-1)?.failures.join("\n") ?? "";
      expect([what, res.passed]).toEqual([what, false]);
      expect([what, said]).toEqual([what, expect.stringContaining("--verify cannot see a save on Fiori once its toast is gone")]);
      expect([what, why.test(said)]).toEqual([what, true]);
      // Only GETs of the service's own $metadata and objects were sent, never the import.
      expect(paths(fresh).filter((p) => !p.endsWith("/$metadata") && !p.includes("Orders("))).toEqual([]);
    }
  });

  test("SAP_MASK_FIELDS: a listed field is not compared, and the value SAP has is in no answer", async () => {
    const { accepted, fresh, before } = await savedByHand();
    (fresh.backend["4500001"] as { Note: string }).Note = "classified 4711";
    useMasker({ SAP_MASK_FIELDS: "Note" });
    const res = await verify(fresh, accepted, before);
    expect(res.passed).toBe(false);
    const said = JSON.stringify(res);
    expect(said).not.toContain("classified 4711");
    expect(res.steps.at(-1)?.failures.join("\n")).toContain("OData could not show it: Note is in SAP_MASK_FIELDS, so it is not compared");
    // Listed at the PREPARED stop too (the replay asks for its value, a secret): nothing is read for it, and the run keeps nothing of it.
    const masked = await savedByHand(() => useMasker({ SAP_MASK_FIELDS: "Note" }), undefined, undefined, { masked: "urgent" });
    expect(masked.readBefore).toEqual([]);
    expect(masked.before).toBeUndefined();
  });

  test("a capture from the toast that later steps use: the save is shown, but the steps after it cannot go on", async () => {
    const { accepted, fresh, before } = await savedByHand();
    accepted.steps.push({ action: { do: "set", id: "Note", value: "see ${order}" } });
    const res = await verify(fresh, accepted, before);
    expect(res.passed).toBe(false);
    expect(res.steps[0]?.failures.join("\n")).toContain("${order} comes from the toast, which is gone, and a step after this one uses it");
  });

  test("the CLI: the PREPARED run reads before the Save and keeps hashes in its receipt; --verify compares; each GET in the ledger as a read", async () => {
    const { t, r } = await recorded();
    await r.accept(t.name, "all");
    const accepted = await r.load(t.name);
    const fresh = new OrdersFiori();
    fresh.base = 300;
    const dir = await mkdtemp(join(tmpdir(), "fiori-verify-"));
    dirs.push(dir);
    const file = join(dir, "orders.saptest.json");
    await writeFile(file, serializeTest(accepted));
    const state = join(dir, "state");
    const ledger = new Ledger(join(dir, "ledger"), "replay");
    const out: string[] = [];
    expect(await replayCommand([file], [fresh], off, (x) => void out.push(x), ledger, state)).toBe(1);
    expect(out.join("\n")).toContain("PREPARED");
    const receipt = await readReceipt(state, file, accepted);
    expect(receipt?.latest).toMatchObject({ status: "prepared", prepared: 11, before: { "10": { was: "other" } } });
    // Hashes, no values: the receipt holds neither the note typed nor the one SAP had.
    expect(JSON.stringify(receipt)).not.toContain("urgent");
    // The person saves; minutes later the toast is gone.
    fresh.run({ do: "press", id: "__button307" });
    fresh.toastMs = 0;
    fresh.acts = [];
    out.length = 0;
    const code = await replayCommand([file, "--verify"], [fresh], off, (x) => void out.push(x), ledger, state);
    expect(out.join("\n")).toContain('saved, as OData reads it now: Note = "urgent" (step 10)');
    expect(code).toBe(0);
    const order = `${SERVICE}/Orders('4500001')`;
    expect(paths(fresh)).toEqual([`${SERVICE}/$metadata`, order, `${SERVICE}/$metadata`, order]);
    const entries = (await readFile(ledger.file(), "utf8")).split("\n").filter(Boolean).map((l) => JSON.parse(l) as LedgerEntry);
    const reads = entries.filter((e) => e.action.do === "odata");
    expect(reads.map(ledgerLine)).toEqual([
      expect.stringMatching(/ ran .*odata GET \/sap\/opu\/odata\/sap\/ZORDERS_SRV\/\$metadata\?sap-client=100 {2}→ 200 OK {2}· replay, writes off$/),
      expect.stringMatching(/ ran .*odata GET \/sap\/opu\/odata\/sap\/ZORDERS_SRV\/Orders\('4500001'\)\?sap-client=100 {2}→ 200 OK {2}· replay, writes off$/),
      expect.stringMatching(/ ran .*odata GET \/sap\/opu\/odata\/sap\/ZORDERS_SRV\/\$metadata\?sap-client=100 {2}→ 200 OK {2}· replay, writes off$/),
      expect.stringMatching(/ ran .*odata GET \/sap\/opu\/odata\/sap\/ZORDERS_SRV\/Orders\('4500001'\)\?sap-client=100 {2}→ 200 OK {2}· replay, writes off$/),
    ]);
    expect(reads.every((e) => e.risk === "read" && !mayHaveWritten(e))).toBe(true);
    expect(fresh.acts).toEqual([]);
    expect(fresh.saved).toBe(1);
  });

  test("a value SAP had before the Save shows no save: never a pass, saved or not, draft discarded or not (review of #350)", async () => {
    const cases: [string, (s: OrdersFiori) => void, (s: OrdersFiori) => void][] = [
      ["not saved", () => {}, () => {}],
      ["saved", () => {}, (s) => s.run({ do: "press", id: "__button307" })],
      ["a draft discarded", (s) => (s.drafts = true), (s) => (s.inDraft = false)],
      ["a draft saved", (s) => (s.drafts = true), (s) => s.run({ do: "press", id: "__button307" })],
    ];
    for (const [what, setup, after] of cases) {
      // A run before stored that note (the recording's own Save): SAP has it already.
      const { accepted, fresh, before } = await savedByHand((s) => {
        (s.backend["4500001"] as { Note: string }).Note = "urgent";
        setup(s);
      }, after);
      expect([what, before?.["10"]?.was]).toEqual([what, "held"]);
      const res = await verify(fresh, accepted, before);
      const last = res.steps.at(-1);
      const said = last?.failures.join("\n") ?? "";
      expect([what, res.passed]).toEqual([what, false]);
      expect([what, said]).toEqual([what, expect.stringContaining('OData could not show it: SAP had Note = "urgent" before the Save already')]);
      expect([what, last?.passed.join("\n")]).toEqual([what, expect.not.stringContaining("saved, as OData reads it now")]);
    }
  });

  test("a new order in a draft app: nothing in SAP before the Save, so the value read after it shows the save", async () => {
    const { accepted, fresh, before } = await savedByHand((s) => Object.assign(s, { drafts: true, newDraft: true }));
    expect(before?.["10"]?.was).toBe("new");
    const res = await verify(fresh, accepted, before);
    expect(res.steps.at(-1)?.failures).toEqual([]);
    expect(res.passed).toBe(true);
  });

  test("no read before the Save (no PREPARED run of the CLI): never a pass, and nothing is read", async () => {
    const { accepted, fresh } = await savedByHand();
    const res = await verify(fresh, accepted, undefined);
    expect(res.passed).toBe(false);
    expect(res.steps.at(-1)?.failures.join("\n")).toContain("OData could not show it: nothing was read when the run stopped before the Save");
    expect(fresh.odata).toEqual([]);
  });

  test("a variable the PREPARED run had another value for: not compared, and the answer asks for its --var (review of #350)", async () => {
    // Step 10 types ${note}, and the Save's accepted check of the field expects it.
    const change = (t: SapTest) => {
      t.variables.note = { value: "urgent" };
      const steps = JSON.parse(JSON.stringify(t.steps).replaceAll('"urgent"', '"${note}"')) as SapTest["steps"];
      t.steps.splice(0, t.steps.length, ...steps);
    };
    const { accepted, fresh, before } = await savedByHand(undefined, undefined, change, { note: "call back" });
    expect(fresh.backend["4500001"]?.Note).toBe("call back");
    // Without the --var of the PREPARED run: its default "urgent" is not what was set, so it is not compared.
    const without = await verify(fresh, accepted, before);
    const said = without.steps.at(-1)?.failures.join("\n") ?? "";
    expect(without.passed).toBe(false);
    expect(said).not.toContain("OData has Note");
    expect(said).toContain("Note: the PREPARED run set another value: give it the same --var values");
    // With it: compared, and the save is shown.
    fresh.odata = [];
    const res = await verify(fresh, accepted, before, off, { note: "call back" });
    expect(res.steps.at(-1)?.failures).toEqual([]);
    expect(res.passed).toBe(true);
    expect(res.steps.at(-1)?.passed.join("\n")).toContain('saved, as OData reads it now: Note = "call back" (step 10)');
  });
});
