/**
 * A list in memory for the rows-by-content tests (SAP-47 b): an ALV grid of orders and a table control of items on
 * one Web GUI or SAP GUI screen, or a Fiori table. Rows can be sorted and added between a recording and its replay.
 * The view lines follow the formats of the real readers; every value is synthetic.
 */
import { compact } from "../../src/core/compact.js";
import type { Action, Assessment, Driver, LookOptions, SessionInfo, Surface, SurfaceName } from "../../src/core/types.js";
import { ActionError } from "../../src/core/types.js";

export const GRID = "wnd[0]/usr/cntlGRID/shellcont/shell";
export const TBL = "wnd[0]/usr/tblZITEMS";
export const FTABLE = "items";

export interface Order {
  VBELN: string;
  KUNNR: string;
  NETWR: string;
}
export interface Item {
  POSNR: string;
  MATNR: string;
  MENGE: string;
}

export class RowsSap implements Surface {
  readonly name: SurfaceName;
  info: SessionInfo;
  transaction = "SMEN";
  screen = "100";
  status = "";
  orders: Order[] = [
    { VBELN: "0001", KUNNR: "C1", NETWR: "10.00" },
    { VBELN: "0002", KUNNR: "C2", NETWR: "20.00" },
    { VBELN: "0003", KUNNR: "LOCKED", NETWR: "30.00" },
  ];
  items: Item[] = [
    { POSNR: "10", MATNR: "M-01", MENGE: "1" },
    { POSNR: "20", MATNR: "M-02", MENGE: "2" },
    { POSNR: "30", MATNR: "M-03", MENGE: "3" },
  ];
  /** The grid's and the table control's first row on screen; rows shown at once. */
  gridFirst = 0;
  tblFirst = 0;
  visible = 5;
  /** The most rows one read of a range gives, as the Fiori driver caps it. */
  perRead = Number.POSITIVE_INFINITY;
  tblVisible = 3;
  opened: string | undefined;
  selected: number | undefined;
  acts: Action[] = [];
  /** Looks with a range of rows, as [id, from, to]. */
  ranges: [string, number, number][] = [];

  constructor(name: SurfaceName = "webgui") {
    this.name = name;
    this.info = { id: "rows:1", surface: name, system: "XYZ", client: "100", where: "fake list", transaction: "SMEN", title: "SAP Easy Access" };
  }

  sortBy(col: keyof Order, desc = false): void {
    this.orders.sort((a, b) => (desc ? -1 : 1) * a[col].localeCompare(b[col]));
  }

  private gridBlock(from: number, to: number): string[] {
    const head = `${GRID}  grid  ${this.orders.length} rows; rows can be selected; columns: VBELN=Order | KUNNR=Customer | NETWR=Net value`;
    const rows = this.orders.slice(from, to + 1).map((o, i) => `  row ${from + i}: ${o.VBELN} | ${o.KUNNR} | ${o.NETWR}`);
    return [head, ...rows];
  }

  private tblBlock(first: number, count: number): string[] {
    const head = `${TBL}  table  rows ${this.items.length} (visible ${this.tblVisible}${first ? `, first ${first}` : ""}); columns: Item | Material | Qty`;
    const cells = this.items.slice(first, first + count).flatMap((it, v) => [
      `${TBL}/txtZPOS-POSNR[0,${v}]  field  Item = "${it.POSNR}"  (read-only)`,
      `${TBL}/ctxtZPOS-MATNR[1,${v}]  field  Material = "${it.MATNR}"  (read-only)`,
      `${TBL}/txtZPOS-MENGE[2,${v}]  field  Qty = "${it.MENGE}"  (edit)`,
    ]);
    return [head, ...cells];
  }

  private fioriBlock(from: number, to: number): string[] {
    const n = this.orders.length;
    const rows = this.orders.slice(from, to + 1).map((o, i) => `  row ${from + i} #items-row-${from + i}: ${o.VBELN} | ${o.KUNNR} | ${o.NETWR}`);
    return [`Table #${FTABLE} columns: Order | Customer | Net value (${n} rows, ${n} loaded; rows ${from}-${from + rows.length - 1} here)`, ...rows];
  }

  view(): string {
    if (this.name === "fiori") {
      const out = [`FIORI #SalesOrder-manage  system XYZ  client 100`, `Table #${FTABLE} columns: Order | Customer | Net value (${this.orders.length} rows, ${this.orders.length} loaded)`];
      if (this.opened) out.push(`Text #title: Order ${this.opened}`);
      return out.join("\n");
    }
    const title = this.transaction === "SMEN" ? "SAP Easy Access" : this.screen === "100" ? "Orders" : `Order ${this.opened}`;
    const out = [`TRANSACTION ${this.transaction}  PROGRAM ZLIST  SCREEN ${this.screen}  SYSTEM XYZ (100)`, `WINDOW wnd[0]  "${title}"`, "wnd[0]/tbar[0]/okcd  command-field", "wnd[0]/tbar[0]/btn[3]  button  Back (F3)"];
    if (this.transaction === "ZL05" && this.screen === "100") {
      out.push("wnd[0]/tbar[0]/btn[11]  button  Save (Ctrl+S)");
      out.push(...this.gridBlock(this.gridFirst, this.gridFirst + this.visible - 1));
      out.push(...this.tblBlock(this.tblFirst, this.tblVisible));
    } else if (this.transaction === "ZL05") out.push(`wnd[0]/usr/txtZORD-VBELN  field  Order = "${this.opened}"  (read-only)`);
    if (this.status) out.push(`wnd[0]/sbar  status  ${this.status}`);
    return out.join("\n");
  }

  look(o: LookOptions): string {
    if (!o.id) return o.compact ? compact(this.view()) : this.view();
    const is = (full: string) => o.id === full || full.endsWith(`/${o.id}`);
    if (o.rows) this.ranges.push([o.id, o.rows.from, o.rows.to]);
    if (this.name === "fiori" && o.id === FTABLE) {
      // A Fiori table gives its rows only when a range is asked for.
      if (!o.rows) return this.fioriBlock(0, -1).join("\n");
      return this.fioriBlock(o.rows.from, Math.min(o.rows.to, o.rows.from + this.perRead - 1, this.orders.length - 1)).join("\n");
    }
    if (this.name !== "fiori" && this.transaction === "ZL05" && this.screen === "100") {
      if (is(GRID)) {
        const [from, to] = o.rows ? [o.rows.from, Math.min(o.rows.to, this.orders.length - 1)] : [this.gridFirst, this.gridFirst + this.visible - 1];
        return this.gridBlock(from, to).join("\n");
      }
      if (is(TBL)) {
        // A range scrolls the table there to read it, and back after (core/rows.ts readRows).
        const block = o.rows ? this.tblBlock(o.rows.from, o.rows.to - o.rows.from + 1) : this.tblBlock(this.tblFirst, this.tblVisible);
        return compact(block.join("\n"));
      }
    }
    throw new ActionError(`No control ${o.id} on this screen.`);
  }

  private run(a: Action): string {
    this.acts.push(a);
    this.status = "";
    if (a.do === "okcode") {
      const t = /^\/n(\S*)$/i.exec(String(a.value))?.[1]?.toUpperCase() ?? "";
      this.transaction = t || "SMEN";
      this.screen = "100";
      this.gridFirst = 0;
      this.tblFirst = 0;
      this.opened = undefined;
      return `okcode ${a.value}`;
    }
    if (a.do === "key" && Number(a.key) === 3) {
      this.screen = "100";
      this.opened = undefined;
      return "key F3";
    }
    if (a.do === "key" && Number(a.key) === 11) {
      this.status = "S: Saved";
      return "key Control+s";
    }
    const id = String(a.id ?? "");
    const row = typeof a.row === "number" ? a.row : undefined;
    if (this.name === "fiori" && id === FTABLE && row !== undefined) {
      const o = this.orders[row];
      if (!o) throw new ActionError(`${FTABLE} has ${this.orders.length} rows loaded; row ${row} is not among them`);
      if (a.do === "press" || (a.do === "grid" && a.how === "double")) this.opened = o.VBELN;
      else this.selected = row;
      return `${a.do} row ${row}`;
    }
    if (id.endsWith("cntlGRID/shellcont/shell") || id === "cntlGRID/shell") {
      if (row === undefined || !this.orders[row]) throw new ActionError(`${GRID} has no row ${row}`);
      if (a.do === "grid" && a.how === "double") {
        this.opened = this.orders[row]?.VBELN;
        this.screen = "200";
        return `double-clicked row ${row}`;
      }
      if (a.do === "select") {
        this.selected = row;
        return `selected row ${row}`;
      }
    }
    const cell = /tblZITEMS\/(\w+)ZPOS-(\w+)\[(\d+),(\d+)\]$/.exec(id);
    if (cell && a.do === "set") {
      const r = row ?? this.tblFirst + Number(cell[4]);
      const it = this.items[r];
      if (!it) throw new ActionError(`row ${r}: ${TBL} has ${this.items.length} rows`);
      it.MENGE = String(a.value ?? "");
      return `set row ${r}`;
    }
    throw new ActionError(`cannot ${a.do} ${id}`);
  }

  /** The guard's rating: a double-click on a row whose customer is LOCKED writes (as a row whose action posts would). */
  rate(a: Action): Assessment {
    if (a.do === "key" && Number(a.key) === 11) return { risk: "commit", reason: "key 11: Save" };
    const row = typeof a.row === "number" ? this.orders[a.row] : undefined;
    if (a.do === "grid" && row?.KUNNR === "LOCKED") return { risk: "commit", reason: `row ${a.row} posts` };
    return { risk: "navigate", reason: a.do };
  }

  driver(): Driver {
    const self = this;
    return {
      get info() {
        return self.info;
      },
      refresh: async () => {
        self.info = { ...self.info, transaction: self.transaction };
        return { ...self.info };
      },
      valid: async () => true,
      look: async (o) => self.look(o),
      assess: async (a) => self.rate(a),
      act: async (a) => self.run(a),
      screenshot: async () => Buffer.from(""),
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
