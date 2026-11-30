/**
 * The demo SAP: a small synthetic SAP in memory, for the tutorial and for
 * trying the server, the CLI and the SDK with no SAP system and no
 * credentials. `SAP_SURFACES=demo` turns it on. No SAP data: every
 * transaction, order and customer here is made up.
 *
 *   ZA01  Create Order: screen 100 (customer, quantity, a checkbox) -> Enter -> screen 200 -> Save (key 11):
 *         back on 100 with "S: Order <n> has been saved"
 *   ZA03  Display Order: screen 100 (order) -> Enter -> screen 300 with the order's fields, two tabs and a table;
 *         an unknown order stays on 100 with "E: Order <n> does not exist"
 *
 * Its screens use the full view format of SAP GUI and Web GUI, and the
 * compact view is made from them by the same function as for a real SAP
 * (core/compact.ts). It is a surface of its own, "demo", that runs alone
 * (surfaces.ts), and says it is synthetic wherever it shows: the session
 * list, the screen's header, SAP Easy Access. It opens no network
 * connection and writes no file: state lives in the process, and a new
 * process starts with orders 4900 and 5000 only. Every action goes through
 * the guard like any surface's (normalise, assess, decide). The test fakes
 * (test/record-fakes.ts) build on this class and turn its knobs (popups,
 * warnings, a moved subscreen).
 */
import { compact, controlBlock } from "../core/compact.js";
import type { Action, Assessment, DoctorCheck, Driver, LookOptions, SessionInfo, Surface, SurfaceName } from "../core/types.js";
import { ActionError } from "../core/types.js";
import { vkeyNumber } from "../sapgui/keys.js";

/** A key action with its key as SAP's virtual key number ("Enter" -> 0, "Control+S" -> 11), as SAP GUI takes it. */
const vkeyed = (a: Action): Action => (a.do === "key" ? { ...a, key: vkeyNumber(a.key ?? a.value) ?? (a.key as number) } : a);

export interface Popup {
  title: string;
  text: string;
  question?: boolean;
}

interface Order {
  customer: string;
  quantity: string;
  rush: boolean;
}

export interface DemoOptions {
  /** The surface its sessions are listed as. Default "demo"; the test fakes play Web GUI or SAP GUI. */
  name?: SurfaceName;
  system?: string;
  client?: string;
  user?: string;
  id?: string;
  where?: string;
  /** A second way to read the surface its sessions carry; none by default. */
  method?: string | undefined;
  /**
   * The demo as users see it: the compact view made from the full one, a line on
   * SAP Easy Access that says what there is to do, a doctor check, and no
   * screenshot. Off for the test fakes, whose views stay as they were written.
   */
  demo?: boolean;
}

export class DemoSap implements Surface {
  readonly name: SurfaceName;
  readonly method: string | undefined;
  info: SessionInfo;
  readonly demo: boolean;
  transaction = "SMEN";
  screen = "100";
  status = "";
  fields: Record<string, string> = {};
  rush = false;
  tab = "T\\01";
  orders = new Map<string, Order>([["5000", { customer: "2200", quantity: "2", rush: true }]]);
  next = 5001;
  shown: string | undefined;
  /** Set to wrap the order screen's fields in another subscreen, as a changed screen would. */
  moved = false;
  acts: Action[] = [];
  /** Popups SAP shows after Enter on an order in ZA03, by order: an Information popup is text and Continue, a question has Yes and No. */
  popupsFor = new Map<string, Popup[]>();
  /** The popups open now, the one in front first. */
  popups: Popup[] = [];
  /** After an action, this many looks still show the screen from before it, with the note that SAP is still working. */
  lag = 0;
  private stale: { view: string; left: number } | undefined;
  /** ZA01: a quantity above this shows the availability control screen after Enter. */
  available = Number.POSITIVE_INFINITY;
  /** ZA01: Save first answers with this warning in the status bar and saves nothing; the Enter that acknowledges it saves. */
  saveWarning: string | undefined;
  private warned = false;
  private readonly client: string;

  constructor(o: DemoOptions = {}) {
    this.name = o.name ?? "demo";
    this.method = o.method;
    this.demo = o.demo ?? true;
    this.client = o.client ?? "100";
    // The tutorial's second order: another customer, for a check that holds for one order only.
    if (this.demo) this.orders.set("4900", { customer: "3100", quantity: "5", rush: false });
    this.info = {
      id: o.id ?? "demo:1",
      surface: this.name,
      system: o.system ?? "DEMO",
      client: this.client,
      ...(o.user ? { user: o.user } : {}),
      where: o.where ?? "demo SAP: synthetic, in memory",
      ...(this.method ? { method: this.method } : {}),
      transaction: "SMEN",
      title: "SAP Easy Access",
    };
  }

  private program(): string {
    if (this.popups[0]) return this.popups[0].question ? "SAPLSPO1" : `SAPMZ${this.transaction.slice(1)}`;
    if (this.screen === "500") return "SAPLATP4";
    return this.transaction === "SMEN" ? "SAPLSMTR_NAVIGATION" : `SAPMZ${this.transaction.slice(1)}`;
  }

  private screenNo(): string {
    if (this.popups[0]) return this.popups[0].question ? "0500" : "102";
    return this.screen;
  }

  private title(): string {
    if (this.transaction === "SMEN") return "SAP Easy Access";
    if (this.transaction === "ZA01") return this.screen === "100" ? "Create Order: Initial Screen" : this.screen === "500" ? "Create Order: Availability Control" : "Create Order: Overview";
    return this.screen === "100" ? "Display Order: Initial Screen" : `Display Order ${this.shown}: Overview`;
  }

  /** The screen in the full view format: every control with its whole scripting id. */
  view(): string {
    const out = [`TRANSACTION ${this.transaction}  PROGRAM ${this.program()}  SCREEN ${this.screenNo()}  SYSTEM ${this.info.system} (${this.client})${this.demo ? " synthetic" : ""}`, `WINDOW wnd[0]  "${this.title()}"`, "wnd[0]/tbar[0]/okcd  command-field", "wnd[0]/tbar[0]/btn[3]  button  Back (F3)"];
    const f = (id: string, label: string, edit = true) => out.push(`wnd[0]/usr/${id}  field  ${label} = "${this.fields[id.slice(id.lastIndexOf("/") + 1)] ?? ""}"  (${edit ? "edit" : "read-only"})`);
    if (this.transaction === "SMEN" && this.demo) out.push("wnd[0]/usr/txtDEMO-HINT  label  Demo SAP, synthetic data. ZA01 creates an order; ZA03 displays one (orders 4900 and 5000 exist).");
    if (this.transaction === "ZA01" && this.screen === "100") {
      f("ctxtZORD-KUNNR", "Customer");
      f("txtZORD-MENGE", "Quantity");
      out.push(`wnd[0]/usr/chkZORD-RUSH  checkbox  [${this.rush ? "x" : " "}] Rush order`);
    } else if (this.transaction === "ZA01" && this.screen === "500") {
      out.push("wnd[0]/tbar[1]/btn[7]  button  Delivery proposal (F7)");
      out.push("wnd[0]/tbar[1]/btn[0]  button  Continue (Enter)");
      out.push(`wnd[0]/usr/txtZORD-MENGE  field  Order quantity = "${this.fields["txtZORD-MENGE"] ?? ""}"  (read-only)`);
    } else if (this.transaction === "ZA01") {
      f("ctxtZORD-KUNNR", "Customer", false);
      out.push("wnd[0]/tbar[0]/btn[11]  button  Save (Ctrl+S)");
    } else if (this.transaction === "ZA03" && this.screen === "100") f("ctxtZORD-VBELN", "Order");
    else if (this.transaction === "ZA03") {
      const o = this.orders.get(this.shown ?? "") as Order;
      const sub = this.moved ? "subNEW:SAPMZA03:0310/" : "subHEAD:SAPMZA03:0301/";
      out.push(`wnd[0]/usr/${sub}ctxtZORD-VBELN  field  Order = "${this.shown}"  (read-only)`);
      out.push(`wnd[0]/usr/${sub}ctxtZORD-KUNNR  field  Customer = "${o.customer}"  (read-only)`);
      out.push(`wnd[0]/usr/${sub}chkZORD-RUSH  checkbox  [${o.rush ? "x" : " "}] Rush order`);
      out.push(`wnd[0]/usr/tabsTS/tabpT\\01  tab  Sales${this.tab === "T\\01" ? " (selected)" : ""}`);
      out.push(`wnd[0]/usr/tabsTS/tabpT\\02  tab  Items${this.tab === "T\\02" ? " (selected)" : ""}`);
      if (this.tab === "T\\02") {
        out.push("wnd[0]/usr/tabsTS/tabpT\\02/tblITEMS  table  rows 1 (visible 5); columns: Item | Material | Quantity");
        out.push('wnd[0]/usr/tabsTS/tabpT\\02/tblITEMS/txtZPOS-POSNR[0,0]  field   = "10"  (read-only)');
        out.push(`wnd[0]/usr/tabsTS/tabpT\\02/tblITEMS/txtZPOS-MENGE[2,0]  field   = "${o.quantity}"  (read-only)`);
      }
    }
    if (this.status) out.push(`wnd[0]/sbar  status  ${this.status}`);
    const p = this.popups[0];
    if (p) {
      out.push(`WINDOW wnd[1]  "${p.title}"`, `wnd[1]/usr/txtMESSTXT1  label  ${p.text}`);
      if (p.question) out.push("wnd[1]/usr/btnSPOP-OPTION1  button  Yes", "wnd[1]/usr/btnSPOP-OPTION2  button  No");
      else out.push("wnd[1]/tbar[0]/btn[0]  button  Continue (Enter)");
    }
    return out.join("\n");
  }

  private find(id: string): string {
    const ids = this.view()
      .split("\n")
      .map((l) => l.split("  ")[0] ?? "");
    const hit = ids.find((x) => x === id) ?? ids.find((x) => x.endsWith(`/${id}`));
    // The test fakes keep the message their tests were written against.
    if (!hit) throw new ActionError(`no control named ${id}${this.demo ? " on this screen: sap_look shows the ids there are" : ""}`);
    return hit;
  }

  /** The full id an action names, when the screen has it. */
  private target(a: Action): string | undefined {
    try {
      return a.id === undefined ? undefined : this.find(String(a.id));
    } catch {
      return undefined;
    }
  }

  /**
   * What the guard needs to know: may this action write? Fails closed, as a real surface does: only what is
   * known not to save is read or navigate. Save, the Enter that acknowledges a save warning, Yes on a question,
   * and any command but /n<transaction> are commits, and so is anything this demo does not know.
   */
  assess(given: Action): Assessment {
    const a = vkeyed(given);
    const p = this.popups[0];
    const id = this.target(a) ?? String(a.id ?? "");
    switch (a.do) {
      case "set":
      case "check":
      case "select":
      case "focus":
        return { risk: "navigate", reason: `${a.do} only types or selects; nothing is saved` };
      case "f4":
      case "scroll":
        return { risk: "read", reason: `${a.do} only reads` };
      case "okcode":
        return /^\/n\w*$/i.test(String(a.value ?? "").trim()) ? { risk: "navigate", reason: "/n opens a transaction; unsaved input is dropped" } : { risk: "commit", reason: `command ${String(a.value)} is not known to be safe` };
      case "key": {
        if (a.key === 11) return { risk: "commit", reason: "key 11: Save" };
        if (a.key === 0 && p?.question) return { risk: "commit", reason: "Enter on a question popup answers it" };
        if (a.key === 0 && this.warned) return { risk: "commit", reason: "Enter acknowledges the warning Save raised, and saves" };
        if (a.key === 0 || a.key === 3 || a.key === 12) return { risk: "navigate", reason: `key ${a.key}` };
        return { risk: "commit", reason: `key ${String(a.key)} is not known to be safe` };
      }
      case "press": {
        if (/btnSPOP-OPTION2$/.test(id) || /\/btn\[3\]$/.test(id)) return { risk: "navigate", reason: "No or Back" };
        if (p && !p.question && id === "wnd[1]/tbar[0]/btn[0]") return { risk: "navigate", reason: "Continue on a popup that informs" };
        if (!p && this.screen === "500" && id === "wnd[0]/tbar[1]/btn[0]") return { risk: "navigate", reason: "Continue on the availability screen" };
        return { risk: "commit", reason: `button ${id} is not known to be safe` };
      }
      default:
        return { risk: "commit", reason: `${a.do} is not known to be safe here` };
    }
  }

  /**
   * The demo's own ways to Save and to go Back, as one key each: the Save and Back buttons it shows, and the
   * commands /11 and /3. The guard has judged the action as given (assess: Save is a commit) before this.
   */
  private asKey(a: Action): Action {
    if (!this.demo) return a;
    const id = a.do === "press" ? this.target(a) : undefined;
    const command = a.do === "okcode" ? /^\/(11|3)$/.exec(String(a.value ?? "").trim())?.[1] : undefined;
    if (id === "wnd[0]/tbar[0]/btn[11]" || command === "11") return { do: "key", key: 11 };
    if (id === "wnd[0]/tbar[0]/btn[3]" || command === "3") return { do: "key", key: 3 };
    return a;
  }

  private run(given: Action): string {
    this.acts.push(given);
    const p = this.popups[0];
    const a = p ? vkeyed(given) : vkeyed(this.asKey(given));
    if (p) {
      // A popup takes the keys and its own buttons; everything else waits behind it.
      if (a.do === "okcode") throw new ActionError("A popup window is open and blocks the command field: answer or close the popup first.");
      if (a.do === "key" && a.key === 12) {
        this.popups = [];
        return "key Escape";
      }
      if ((a.do === "key" && a.key === 0 && !p.question) || (a.do === "press" && a.id === "wnd[1]/tbar[0]/btn[0]" && !p.question) || (a.do === "press" && /SPOP-OPTION/.test(String(a.id)) && p.question)) {
        this.popups.shift();
        return `pressed ${a.id ?? "Enter"}`;
      }
      throw new ActionError(`cannot ${a.do} ${a.id ?? ""} while the popup "${p.title}" is open`);
    }
    this.status = "";
    // The Enter that acknowledges a warning raised by Save carries the save through.
    if (a.do === "key" && a.key === 0 && this.warned) return this.save();
    if (a.do !== "key" || a.key !== 11) this.warned = false;
    if (a.do === "okcode") {
      const t = /^\/n(\S*)$/i.exec(String(a.value))?.[1]?.toUpperCase();
      if (t === undefined) throw new ActionError(`unknown command ${String(a.value)}${this.demo ? ": the demo SAP knows /n<transaction>, /11 (Save) and /3 (Back)" : ""}`);
      if (t && t !== "ZA01" && t !== "ZA03") {
        this.status = `E: Transaction ${t} does not exist`;
        return `okcode ${a.value}`;
      }
      this.transaction = t || "SMEN";
      this.screen = "100";
      this.fields = {};
      this.rush = false;
      this.tab = "T\\01";
      return `okcode ${a.value}`;
    }
    if ((a.do === "key" && a.key === 0) || (a.do === "press" && a.id === "wnd[0]/tbar[1]/btn[0]" && this.screen === "500")) {
      if (this.transaction === "ZA01" && this.screen === "500") this.screen = "200";
      else if (this.transaction === "ZA01" && this.screen === "100") {
        if (!this.fields["ctxtZORD-KUNNR"]) this.status = "E: Fill in all required fields";
        else if (Number(this.fields["txtZORD-MENGE"] ?? 0) > this.available) this.screen = "500";
        else this.screen = "200";
      } else if (this.transaction === "ZA03" && this.screen === "100") {
        const n = this.fields["ctxtZORD-VBELN"] ?? "";
        if (this.orders.has(n)) {
          this.shown = n;
          this.screen = "300";
          this.popups = [...(this.popupsFor.get(n) ?? [])];
        } else this.status = `E: Order ${n} does not exist`;
      }
      return "key Enter";
    }
    if (a.do === "key" && a.key === 3) {
      this.screen = "100";
      return "key F3";
    }
    if (a.do === "key" && a.key === 11) {
      if (this.transaction !== "ZA01" || this.screen !== "200") throw new ActionError("nothing to save here");
      if (this.saveWarning && !this.warned) {
        this.warned = true;
        this.status = `W: ${this.saveWarning}`;
        return "key Control+s";
      }
      return this.save();
    }
    const id = this.find(String(a.id ?? ""));
    const seg = id.slice(id.lastIndexOf("/") + 1);
    if (a.do === "set") {
      if (this.view().includes(`${id}  field`) && this.view().split("\n").find((l) => l.startsWith(`${id}  `))?.endsWith("(read-only)")) throw new ActionError(`${id} is read-only`);
      this.fields[seg] = String(a.value ?? "");
      return `set ${id}`;
    }
    if (a.do === "check") {
      this.rush = a.value !== false;
      return `${id} checked`;
    }
    if (a.do === "select") {
      this.tab = seg.replace(/^tabp/, "");
      return `selected ${id}`;
    }
    throw new ActionError(`cannot ${a.do} ${id}${this.demo ? ": the demo SAP takes set, check, select, okcode, key, and press on Back, Save and the buttons of popups" : ""}`);
  }

  private save(): string {
    this.warned = false;
    const n = String(this.next++);
    this.orders.set(n, { customer: this.fields["ctxtZORD-KUNNR"] ?? "", quantity: this.fields["txtZORD-MENGE"] ?? "", rush: this.rush });
    this.screen = "100";
    this.fields = {};
    this.status = `S: Order ${n} has been saved`;
    return "key Control+s";
  }

  /** The screen as `look` gives it: the compact view made from the full one, one control, or the full view. */
  read(options: LookOptions): string {
    const full = this.view();
    if (!this.demo) return full;
    if (options.id) {
      const id = this.target({ do: "focus", id: options.id });
      const one = id ? controlBlock(full, id) : undefined;
      if (!one) throw new ActionError(`no control named ${options.id} on this screen: sap_look shows the ids there are`);
      return options.compact ? compact(one) : one;
    }
    return options.compact ? compact(full) : full;
  }

  /** A picture of the window: the demo has none. */
  async screenshot(): Promise<Buffer> {
    throw new ActionError("The demo SAP has no window to take a picture of: sap_look shows its screen.");
  }

  driver(): Driver {
    const refresh = async (): Promise<SessionInfo> => {
      this.info = { ...this.info, transaction: this.transaction, title: this.title() };
      return { ...this.info };
    };
    const self = this;
    return {
      get info() {
        return self.info;
      },
      refresh,
      valid: async () => true,
      look: async (options) => {
        if (this.stale && this.stale.left-- > 0) return `${this.stale.view}\nNOTE SAP is still working on a step (Web GUI has locked the page until its answer is drawn): this screen is from before that step and will change.`;
        return this.read(options ?? { compact: true });
      },
      assess: async (a): Promise<Assessment> => this.assess(a),
      act: async (a) => {
        const view = this.read({ compact: true });
        const note = this.run(a);
        if (this.lag) this.stale = { view, left: this.lag };
        return note;
      },
      screenshot: () => this.screenshot(),
      close: async () => {},
    };
  }

  async discover(): Promise<SessionInfo[]> {
    return [{ ...this.info }];
  }
  async open(): Promise<Driver> {
    return this.driver();
  }
  async doctor(): Promise<DoctorCheck[]> {
    return this.demo ? [{ ok: true, check: "Demo SAP", detail: "synthetic, in memory (SAP_SURFACES=demo): ZA01 and ZA03, orders 4900 and 5000. No real SAP system is looked at" }] : [];
  }
}

/** The demo surface `SAP_SURFACES=demo` adds: one session, its state in this process. */
export function demoSurface(): DemoSap {
  return new DemoSap();
}
