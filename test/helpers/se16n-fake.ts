/**
 * SE16N in memory, for readTable (GitHub #303): SAP Easy Access, SE16N's selection screen with its field list (a table
 * control of 8 rows on the screen, one row per field of the table), and its result (Number of hits and a grid with every
 * column). The views follow the Web GUI reader's format; the guard's rating is the real one of Web GUI (webgui/assess.ts)
 * on the view, unless a test gives its own. Tables and values are synthetic.
 */
import { compact, controlBlock } from "../../src/core/compact.js";
import { readRows } from "../../src/core/rows.js";
import type { Action, Assessment, Driver, LookOptions, SessionInfo, Surface, SurfaceName } from "../../src/core/types.js";
import { ActionError } from "../../src/core/types.js";
import { assessAction as webAssess } from "../../src/webgui/assess.js";

export const LIST = "wnd[0]/usr/tblSAPLSE16NSELFIELDS_TC";
export const GRID = "wnd[0]/usr/cntlRESULT_LIST/shellcont/shell";

export interface FakeTable {
  /** Technical names, the client first. */
  fields: string[];
  texts: string[];
  rows: Record<string, string>[];
}

/** A synthetic company-code table: `n` rows, every fifth in country US. */
export function companies(n: number): FakeTable {
  const fields = ["MANDT", "BUKRS", "BUTXT", "ORT01", "LAND1", "WAERS", "SPRAS", "KTOPL", ...Array.from({ length: 16 }, (_, i) => `ZF${String(i).padStart(2, "0")}`)];
  const texts = ["Client", "Company Code", "Company Name", "City", "Country", "Currency", "Language", "Chart of Accts", ...Array.from({ length: 16 }, (_, i) => `Extra ${i}`)];
  const rows = Array.from({ length: n }, (_, i) => {
    const r: Record<string, string> = { MANDT: "100", BUKRS: String(1000 + i), BUTXT: `Company ${i}`, ORT01: `City ${i}`, LAND1: i % 5 === 0 ? "US" : "DE", WAERS: i % 5 === 0 ? "USD" : "EUR", SPRAS: "E", KTOPL: "INT" };
    for (let k = 0; k < 16; k++) r[`ZF${String(k).padStart(2, "0")}`] = `x${i}-${k}`;
    return r;
  });
  return { fields, texts, rows };
}

export class FakeSe16n implements Surface {
  readonly name: SurfaceName;
  info: SessionInfo;
  tables: Record<string, FakeTable> = { T001: companies(12) };
  screen: "start" | "sel" | "result" = "start";
  transaction = "SMEN";
  tab = "";
  loaded = false;
  low = new Map<string, string>();
  max = "500";
  status = "";
  /** The field list's first row on the screen, and the rows it shows. */
  first = 0;
  visible = 8;
  /** The field list's head says how many rows it has; else "rows ?", as Web GUI writes it when it cannot read the scrollbar. */
  counted = true;
  /** The rows of the last selection (the result grid), and how many matched in all before the maximum. */
  hits: Record<string, string>[] = [];
  acts: Action[] = [];
  assessed: Action[] = [];
  /** SAP stays busy after F8: every view says so (the server's wait runs out). */
  busyAfterF8 = false;
  private busy = false;
  /** A test's own rating, else the real one of Web GUI on the view. */
  rate?: (a: Action, view: string) => Assessment | undefined;

  constructor(name: SurfaceName = "webgui") {
    this.name = name;
    this.info = { id: `${name}:1`, surface: name, system: "XYZ", client: "100", user: "U", where: "fake SE16N", transaction: "SMEN", title: "SAP Easy Access" };
  }

  private def(): FakeTable | undefined {
    return this.tables[this.tab.toUpperCase()];
  }

  /** The full view, as the Web GUI reader writes it. */
  view(): string {
    const head = (t: string, program: string, screen: string, title: string) => [`TRANSACTION ${t}  PROGRAM ${program}  SCREEN ${screen}  SYSTEM XYZ (100)  USER U`, `WINDOW wnd[0]  "${title}"`, "wnd[0]/tbar[0]/okcd  command-field"];
    const out: string[] = [];
    if (this.screen === "start") out.push(...head(this.transaction, "SAPLSMTR_NAVIGATION", "100", "SAP Easy Access"), "wnd[0]/tbar[0]/btn[3]  button  Back (F3)");
    else if (this.screen === "sel") {
      out.push(
        ...head("SE16N", "SAPLSE16N", "100", "General Table Display"),
        "wnd[0]/tbar[0]/btn[11]  button  Save (Ctrl+S)",
        "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
        "wnd[0]/tbar[1]/btn[8]  button  Online (F8)",
        "wnd[0]/tbar[1]/btn[7]  button  Number of Entries (F7)",
        "wnd[0]/tbar[1]/btn[25]  button  All Entries: Delete All Entries (Ctrl+F1)",
        `wnd[0]/usr/ctxtGD-TAB  field  Table = "${this.tab}"  (edit)  (f4)`,
        `wnd[0]/usr/txtGD-MAX_LINES  field  Maximum no. of hits = "${this.max}"  (edit)`,
        "wnd[0]/usr/chkGD-EDIT  checkbox  [ ] Maintain entries  (read-only)",
      );
      const d = this.def();
      if (this.loaded && d) {
        out.push(`${LIST}  table  rows ${this.counted ? d.fields.length : "?"} (visible ${this.visible}${this.first ? `, first ${this.first}` : ""}) "Selection Criteria"; columns: Fld name | Option | Fr.Value | To value | More | Output | Technical name`);
        for (let r = 0; r < this.visible && this.first + r < d.fields.length; r++) {
          const f = d.fields[this.first + r] as string;
          out.push(
            `${LIST}/txtGS_SELFIELDS-SCRTEXT_M[0,${r}]  field  Fld name = "${d.texts[this.first + r]}"  (read-only)`,
            `${LIST}/ctxtGS_SELFIELDS-LOW[2,${r}]  field  Fr.Value = "${this.low.get(f) ?? ""}"  (edit)`,
            `${LIST}/ctxtGS_SELFIELDS-HIGH[3,${r}]  field  To value = ""  (edit)`,
            `${LIST}/txtGS_SELFIELDS-FIELDNAME[6,${r}]  field  Technical name = "${f}"  (read-only)`,
          );
        }
      }
    } else {
      const d = this.def() as FakeTable;
      out.push(
        ...head("SE16N", "SAPLSE16N", "200", `${this.tab}: Display of Entries Found`),
        "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
        "wnd[0]/tbar[1]/btn[8]  button  Refresh (F8)",
        `wnd[0]/usr/txtGD-TAB  field  Search in Table = "${this.tab}"  (read-only)`,
        `wnd[0]/usr/txtGD-NUMBER  field  Number of hits = "${this.hits.length}"  (read-only)`,
        `${GRID}  grid  ${this.hits.length} rows; rows can be selected; columns: ${d.fields.map((f, i) => `${f}=${d.texts[i]}`).join(" | ")}`,
        ...this.hits.map((r, i) => `  row ${i}: ${d.fields.map((f) => r[f] ?? "").join(" | ")}`),
      );
    }
    if (this.status) out.push(`wnd[0]/sbar  status  ${this.status}`);
    if (this.busy) out.unshift("NOTE SAP is still working on a step: the screen below may change");
    return out.join("\n");
  }

  async look(o: LookOptions): Promise<string> {
    const full = this.view();
    if (!o.id) return o.compact ? compact(full) : full;
    const id = [LIST, GRID].find((x) => x === o.id || x.endsWith(`/${o.id}`) || (o.id === "cntlRESULT_LIST/shell" && x === GRID));
    if (!id || !controlBlock(full, id)) throw new ActionError(`No control "${o.id}" on this screen.`);
    if (!o.rows) return compact(controlBlock(full, id) as string, { maxChars: 0, screen: full });
    const source = {
      scrollTo: async (row: number) => {
        if (id === LIST) this.first = Math.max(0, Math.min(row, (this.def()?.fields.length ?? 0) - this.visible));
      },
      block: async () => {
        const now = this.view();
        const block = controlBlock(now, id);
        return block === undefined ? undefined : { block, screen: now };
      },
    };
    return readRows(source, o.id, o.rows.from, o.rows.to, o.cols, { block: controlBlock(full, id) as string, screen: full });
  }

  private run(a: Action): string {
    this.acts.push(a);
    const key = a.do === "key" ? String(a.key) : "";
    if (a.do === "okcode") {
      const t = /^\/n(\S*)$/i.exec(String(a.value))?.[1]?.toUpperCase() ?? "";
      this.status = "";
      if (t === "SE16N") {
        this.screen = "sel";
        this.transaction = "SE16N";
        this.loaded = false;
        this.low.clear();
        this.max = "500";
        this.first = 0;
      } else {
        this.screen = "start";
        this.transaction = t || "SMEN";
      }
      return `okcode ${a.value}`;
    }
    if (this.screen === "sel" && a.do === "set" && /GD-TAB$/.test(String(a.id))) {
      this.tab = String(a.value ?? "");
      return "set table";
    }
    if (this.screen === "sel" && a.do === "set" && /GD-MAX_LINES$/.test(String(a.id))) {
      this.max = String(a.value ?? "");
      return "set max";
    }
    if (this.screen === "sel" && a.do === "set" && /SE16NSELFIELDS_TC$/.test(String(a.id)) && typeof a.row === "number" && String(a.col).toUpperCase() === "LOW") {
      const f = this.def()?.fields[a.row];
      if (!f) throw new ActionError(`row ${a.row}: no such row`);
      this.low.set(f, String(a.value ?? ""));
      return `set row ${a.row}`;
    }
    if (this.screen === "sel" && (key === "0" || key === "Enter")) {
      this.loaded = !!this.def();
      this.status = this.loaded ? "" : `E: Table ${this.tab} is not in the ABAP Dictionary`;
      return "key Enter";
    }
    if (this.screen === "sel" && (key === "8" || key === "F8") && this.loaded && this.busyAfterF8) {
      this.busy = true;
      return "key F8";
    }
    if (this.screen === "sel" && (key === "8" || key === "F8") && this.loaded) {
      const d = this.def() as FakeTable;
      const match = (v: string, want: string) => (want.includes("*") ? new RegExp(`^${want.split("*").map((x) => x.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`).test(v) : v === want);
      const all = d.rows.filter((r) => [...this.low].every(([f, want]) => !want || match(r[f] ?? "", want)));
      this.hits = all.slice(0, Number(this.max) || 500);
      if (!this.hits.length) {
        this.status = "S: No values found";
        return "key F8";
      }
      this.screen = "result";
      this.status = "";
      return "key F8";
    }
    throw new ActionError(`cannot ${a.do} ${String(a.id ?? a.key ?? "")} on this screen`);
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
      assess: async (a) => {
        self.assessed.push(a);
        const view = self.view();
        return self.rate?.(a, view) ?? webAssess(a, view, [], { language: "EN" });
      },
      act: async (a) => self.run(a),
      screenshot: async () => Buffer.from(""),
      close: async () => {},
    };
  }

  async discover(): Promise<SessionInfo[]> {
    return [{ ...this.info, transaction: this.transaction }];
  }
  async open(): Promise<Driver> {
    return this.driver();
  }
  async doctor() {
    return [];
  }
}
