/**
 * A small SAP in memory for the record and replay tests: two transactions
 * with screens in the view format of SAP GUI and Web GUI. Synthetic: no SAP data.
 *
 *   ZA01  create: screen 100 (customer, quantity, a checkbox) -> Enter -> screen 200 -> key 11 saves:
 *         back on 100 with "S: Order <n> has been saved"
 *   ZA03  display: screen 100 (order) -> Enter -> screen 300 with the order's fields, two tabs and a table;
 *         an unknown order stays on 100 with "E: Order <n> does not exist"
 */
import type { Action, Assessment, Driver, SessionInfo, Surface, SurfaceName } from "../../src/core/types.js";
import { ActionError } from "../../src/core/types.js";
import { vkeyNumber } from "../../src/core/sapgui-keys.js";
import { nothingSent } from "../../src/surfaces/webgui/keys.js";

/** What the fake's screenshot holds: the PNG signature, then "png". The trace page inlines only files that start as an image. */
export const FAKE_PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("png")]);

/** A key action with its key as SAP's virtual key number ("Enter" -> 0, "Control+S" -> 11), as SAP GUI takes it. */
const vkeyed = (a: Action): Action => (a.do === "key" ? { ...a, key: vkeyNumber(a.key ?? a.value) ?? (a.key as number) } : a);

export interface Popup {
  title: string;
  text: string;
  question?: boolean;
  /** A question's buttons in its body (SPOP-OPTION1, 2, ...), in place of Yes and No: each answers it. */
  answers?: string[];
  /**
   * Its toolbar's buttons by number, in place of Continue: SAP GUI's ALV "Details" popup has
   * `{ 0: "Close window (Enter)", 71: "Find (Ctrl+F)" }`. Close window, Close, Cancel or Continue closes it.
   */
  buttons?: Record<number, string>;
  /** A grid in its body (the ALV Details popup's rows): the replay does not confirm such a popup. */
  grid?: boolean;
  /**
   * Key 12 is off in it: SAP GUI refuses the key ("The virtual key is not enabled"), and the popup stays. "silent": the
   * key is taken and does nothing, the popup stays as it was (a key a page does not bind).
   */
  f12Off?: boolean | "silent";
}

/** SAP GUI's ALV "Details" popup (VA05, a row's Details): a grid, Close window (Enter) and Find; F12 is off there. */
export const DETAILS: Popup = { title: "Details", text: "", grid: true, f12Off: true, buttons: { 0: "Close window (Enter)", 71: "Find (Ctrl+F)" } };

interface Order {
  customer: string;
  quantity: string;
  rush: boolean;
}

export class FakeSap implements Surface {
  readonly name: SurfaceName;
  info: SessionInfo;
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
  /** The last act was a tree select, which Web GUI keeps in the page (Driver `stayedInPage`). */
  inPage = false;
  /** A tree select's note in other words than Web GUI's, and whether the driver says it stayed in the page. */
  treeNote: string | undefined;
  treeStays = true;
  /** Popups SAP shows after Enter on an order in ZA03, by order: an Information popup is text and Continue, a question has Yes and No. */
  popupsFor = new Map<string, Popup[]>();
  /** The popups open now, the one in front first. */
  popups: Popup[] = [];
  /** After an action, this many looks still show the screen from before it, with the note that SAP is still working. */
  lag = 0;
  private stale: { view: string; left: number } | undefined;
  /** SAP is done with the step `lag` holds back: the next look shows where it led. */
  done(): void {
    this.stale = undefined;
  }
  /** ZA01: a quantity above this shows the availability control screen after Enter. */
  available = Number.POSITIVE_INFINITY;
  /** ZA01: Save first answers with this warning in the status bar and saves nothing; the Enter that acknowledges it saves. */
  saveWarning: string | undefined;
  private warned = false;
  /** ZA01: Enter on screen 100 answers with these warnings, one per Enter, before it goes on to screen 200. */
  enterWarnings: string[] = [];
  private enterWarned = 0;
  /** The guard's view of Enter while a warning shows: a write (as Enter after Save's warning saves). */
  enterOnWarningWrites = false;
  /** ZA01: the screen a warning of `enterWarnings` comes on (another one than 100: the Enter also moved). */
  enterWarningScreen: string | undefined;
  /** ZA01: the transaction the Enter after the last of `enterWarnings` goes on to (a call transaction). */
  afterWarnings: string | undefined;
  /** The message SAP shows when a popup is cancelled (SE16's "Abend during choice of selection criteria"). */
  cancelStatus: string | undefined;
  /** Key 12 closes only the popup in front, and SAP shows the next (VA02's two Information popups in a row); else all. */
  cancelsOne = false;

  constructor(name: SurfaceName = "webgui", system = "ABA") {
    this.name = name;
    this.info = { id: "fake:1", surface: name, system, client: "800", where: "fake session", transaction: "SMEN", title: "SAP Easy Access" };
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

  view(): string {
    const out = [`TRANSACTION ${this.transaction}  PROGRAM ${this.program()}  SCREEN ${this.screenNo()}  SYSTEM ${this.info.system} (800)`, `WINDOW wnd[0]  "${this.title()}"`, "wnd[0]/tbar[0]/okcd  command-field", "wnd[0]/tbar[0]/btn[3]  button  Back (F3)"];
    const f = (id: string, label: string, edit = true) => out.push(`wnd[0]/usr/${id}  field  ${label} = "${this.fields[id.slice(id.lastIndexOf("/") + 1)] ?? ""}"  (${edit ? "edit" : "read-only"})`);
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
      out.push(`WINDOW wnd[1]  "${p.title}"`);
      if (p.text) out.push(`wnd[1]/usr/txtMESSTXT1  label  ${p.text}`);
      if (p.grid) out.push("wnd[1]/usr/cntlGRID/shellcont/shell  grid  2 rows; columns: COLUMNTEXT=Column | VALUE=Cell Content", "  row 0: Order | 5000", "  row 1: Customer | 2200");
      if (p.question) out.push(...(p.answers ?? ["Yes", "No"]).map((b, i) => `wnd[1]/usr/btnSPOP-OPTION${i + 1}  button  ${b}`));
      else if (p.buttons) for (const [n, label] of Object.entries(p.buttons)) out.push(`wnd[1]/tbar[0]/btn[${n}]  button  ${label}`);
      else out.push("wnd[1]/tbar[0]/btn[0]  button  Continue (Enter)");
    }
    return out.join("\n");
  }

  private find(id: string): string {
    const ids = this.view()
      .split("\n")
      .map((l) => l.split("  ")[0] ?? "");
    const hit = ids.find((x) => x === id) ?? ids.find((x) => x.endsWith(`/${id}`));
    if (!hit) throw new ActionError(`no control named ${id}`);
    return hit;
  }

  private run(given: Action): string {
    this.acts.push(given);
    const a = vkeyed(given);
    const p = this.popups[0];
    if (p) {
      // A popup takes the keys and its own buttons; everything else waits behind it.
      if (a.do === "okcode") throw new ActionError("A popup window is open and blocks the command field: answer or close the popup first.");
      if (a.do === "key" && a.key === 12 && p.f12Off === "silent") return "key Escape";
      if (a.do === "key" && a.key === 12 && p.f12Off) throw new ActionError("SAP GUI refused: The virtual key is not enabled.");
      // A toolbar of its own (Enter is its btn[0]): Close window, Close, Cancel or Continue closes it; another one (Find) leaves it.
      const own = p.buttons && (a.do === "press" ? /^wnd\[1\]\/tbar\[0\]\/btn\[(\d+)\]$/.exec(String(a.id))?.[1] : a.do === "key" && a.key === 0 ? "0" : undefined);
      if (p.buttons && own !== undefined) {
        const label = p.buttons[Number(own)];
        if (label === undefined) throw new ActionError(`no control named ${String(a.id)}`);
        if (/^(?:close window|close|cancel|continue)\b/i.test(label)) this.popups.shift();
        return `pressed ${label}`;
      }
      if (a.do === "key" && a.key === 12) {
        this.popups = this.cancelsOne ? this.popups.slice(1) : [];
        if (this.cancelStatus) this.status = this.cancelStatus;
        return "key Escape";
      }
      if ((a.do === "key" && a.key === 0 && !p.question) || (a.do === "press" && a.id === "wnd[1]/tbar[0]/btn[0]" && !p.question) || (a.do === "press" && /SPOP-OPTION/.test(String(a.id)) && p.question)) {
        this.popups.shift();
        return `pressed ${a.id ?? "Enter"}`;
      }
      throw new ActionError(`cannot ${a.do} ${a.id ?? ""} while the popup "${p.title}" is open`);
    }
    // A tree node selected in the page (Web GUI): no request, so the status bar stays as it was. The note is Web GUI's own.
    if (a.do === "tree") return `tree select ${String(a.node ?? "")}\n${this.treeNote ?? nothingSent(a) ?? ""}`;
    this.status = "";
    // The Enter that acknowledges a warning raised by Save carries the save through.
    if (a.do === "key" && a.key === 0 && this.warned) return this.save();
    if (a.do !== "key" || a.key !== 11) this.warned = false;
    if (a.do === "okcode") {
      const t = /^\/n(\S*)$/i.exec(String(a.value))?.[1]?.toUpperCase();
      if (t === undefined) throw new ActionError(`unknown command ${String(a.value)}`);
      if (t && t !== "ZA01" && t !== "ZA03") {
        this.status = `E: Transaction ${t} does not exist`;
        return `okcode ${a.value}`;
      }
      this.transaction = t || "SMEN";
      this.screen = "100";
      this.enterWarned = 0;
      this.fields = {};
      this.rush = false;
      this.tab = "T\\01";
      return `okcode ${a.value}`;
    }
    if ((a.do === "key" && a.key === 0) || (a.do === "press" && a.id === "wnd[0]/tbar[1]/btn[0]" && this.screen === "500")) {
      if (this.transaction === "ZA01" && this.screen === "500") this.screen = "200";
      else if (this.transaction === "ZA01" && this.screen === "100") {
        if (!this.fields["ctxtZORD-KUNNR"]) this.status = "E: Fill in all required fields";
        else if (this.enterWarned < this.enterWarnings.length) {
          this.status = `W: ${this.enterWarnings[this.enterWarned++]}`;
          if (this.enterWarningScreen) this.screen = this.enterWarningScreen;
        } else if (this.enterWarned && this.afterWarnings) this.transaction = this.afterWarnings;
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
    throw new ActionError(`cannot ${a.do} ${id}`);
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

  /** What an action does in place of the above, by `act` (the fake's own) or not: an Enter that posts, a popup or an error after a save. */
  acting: ((a: Action, act: (a: Action) => string) => string) | undefined;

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
      look: async () => {
        if (this.stale && this.stale.left-- > 0) return `${this.stale.view}\nNOTE SAP is still working on a step (Web GUI has locked the page until its answer is drawn): this screen is from before that step and will change.`;
        return this.view();
      },
      assess: async (a): Promise<Assessment> =>
        a.do === "key" && vkeyed(a).key === 11
          ? { risk: "commit", reason: "key 11: Save" }
          : a.do === "key" && vkeyed(a).key === 0 && this.enterOnWarningWrites && this.status.startsWith("W:")
            ? { risk: "commit", reason: "key 0 on a warning" }
            : { risk: "navigate", reason: a.do },
      // As Web GUI's driver says it: the last act stayed in the page (a tree select), whatever its note's words.
      stayedInPage: () => this.inPage,
      act: async (a) => {
        const view = this.view();
        this.inPage = false;
        const note = this.acting ? this.acting(a, (x) => this.run(x)) : this.run(a);
        this.inPage = a.do === "tree" && this.treeStays;
        if (this.lag) this.stale = { view, left: this.lag };
        return note;
      },
      screenshot: async () => FAKE_PNG,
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
