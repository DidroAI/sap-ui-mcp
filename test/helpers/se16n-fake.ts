/**
 * SE16N in memory, for readTable (GitHub #303): SAP Easy Access, SE16N's selection screen with its field list (a table
 * control of 8 rows on the screen, one row per field of the table), and its result (Number of hits and a grid with every
 * column). The views follow the Web GUI reader's format; the guard's rating is the real one of Web GUI (surfaces/webgui/assess.ts)
 * on the view, unless a test gives its own. Tables and values are synthetic.
 *
 * As SE16N does live (0.9.0 final check, 2026-12-24): a search with no hit stays on the selection screen with
 * E "No values found"; a From value with a To value is a range; a date field takes a date in the user's format only (no
 * pattern, no operator) and F8 answers anything else with E "Invalid date format; enter the date in the format ...".
 * After an E message every field of the screen is closed for input, until SE16N starts again (/nSE16N).
 */
import { compact, controlBlock } from "../../src/view/compact.js";
import { readRows } from "../../src/view/rows.js";
import type { Action, Assessment, Driver, LookOptions, SessionInfo, Surface, SurfaceName } from "../../src/core/types.js";
import { ActionError } from "../../src/core/types.js";
import { assessAction as webAssess } from "../../src/surfaces/webgui/assess.js";

export const LIST = "wnd[0]/usr/tblSAPLSE16NSELFIELDS_TC";
export const GRID = "wnd[0]/usr/cntlRESULT_LIST/shellcont/shell";

export interface FakeTable {
  /** Technical names, the client first. */
  fields: string[];
  texts: string[];
  /** Rows by field; a date field's value as SAP keeps it, YYYYMMDD. */
  rows: Record<string, string>[];
  /** The fields that hold dates (DATS): typed and shown in the user's format. */
  dates?: string[];
}

/** A synthetic delivery table: `n` rows, one a day from 2024-05-20, sold-to parties CUST01 to CUST03. */
export function deliveries(n: number): FakeTable {
  const day = (i: number) => new Date(Date.UTC(2024, 4, 20 + i)).toISOString().slice(0, 10).replace(/-/g, "");
  return {
    fields: ["MANDT", "VBELN", "ERDAT", "KUNAG", "LFART", "LIFSK", "GLTRP"],
    texts: ["Client", "Delivery", "Created On", "Sold-To Party", "Delivery Type", "Delivery Block", "Finish Date"],
    // GLTRP holds a date though its name does not say so.
    dates: ["ERDAT", "GLTRP"],
    rows: Array.from({ length: n }, (_, i) => ({ MANDT: "100", VBELN: String(80000100 + i), ERDAT: day(i), KUNAG: `CUST0${(i % 3) + 1}`, LFART: "LF", LIFSK: i % 7 === 3 ? "01" : "", GLTRP: day(i) })),
  };
}

/** A date YYYYMMDD in `format` ("MM/DD/YYYY", "DD.MM.YYYY", "YYYY-MM-DD"). */
export function inFormat(ymd: string, format: string): string {
  return format.replace("YYYY", ymd.slice(0, 4)).replace("MM", ymd.slice(4, 6)).replace("DD", ymd.slice(6, 8));
}

/**
 * A date typed in `format`, as YYYYMMDD; undefined when it is none (a pattern, an operator, another format). As SAP
 * does, 8 digits without separators are read in the format's order: "20021204" is 20.02.1204 on DD.MM.YYYY (0.9.0
 * after-fixes check, N1), 2002-12-04 on YYYY-MM-DD, and no date on MM/DD/YYYY.
 */
function fromFormat(typed: string, format: string): string | undefined {
  // Every character of the format literal but its three parts, each a group.
  const parts: Record<string, string> = { YYYY: "(?<y>\\d{4})", MM: "(?<m>\\d{2})", DD: "(?<d>\\d{2})" };
  const pattern = (f: string) => new RegExp(`^${f.split(/(YYYY|MM|DD)/).map((p) => parts[p] ?? p.replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&")).join("")}$`);
  const g = (pattern(format).exec(typed.trim()) ?? pattern(format.replace(/[^YMD]/g, "")).exec(typed.trim()))?.groups;
  if (!g) return undefined;
  const ymd = `${g.y}${g.m}${g.d}`;
  const t = new Date(0);
  t.setUTCFullYear(Number(g.y), Number(g.m) - 1, Number(g.d));
  return t.getUTCFullYear() === Number(g.y) && t.getUTCMonth() === Number(g.m) - 1 && t.getUTCDate() === Number(g.d) ? ymd : undefined;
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
  high = new Map<string, string>();
  max = "500";
  /** The user's date format (SU3), in which date fields are typed and shown. */
  dateFormat = "MM/DD/YYYY";
  /** What F8 says when nothing matches: live SAP says E "No values found". */
  noHit = "E: No values found";
  /** An E message closed every field (as SAP does after an E outside a field check). */
  closed = false;
  /** Each F8's filters as typed: field, From and To. */
  f8s: [string, string, string][][] = [];
  status = "";
  /** The field list's first row on the screen, and the rows it shows. */
  first = 0;
  visible = 8;
  /**
   * As ECC's Web GUI did live (0.9.1 check, F3: PLAF PEDTR on row 13, then PSTTR on row 12): a set on a row of the field
   * list scrolls the list to that row, and once a filter is typed, a row just above the first one on screen is not
   * scrolled to; the set fails as Web GUI's did. Off: a set takes any row, the list stays where it is.
   */
  stuckOneUp = false;
  /** The field list's head says how many rows it has; else "rows ?", as Web GUI writes it when it cannot read the scrollbar. */
  counted = true;
  /** The rows of the last selection (the result grid), and how many matched in all before the maximum. */
  hits: Record<string, string>[] = [];
  acts: Action[] = [];
  assessed: Action[] = [];
  /** SAP stays busy after F8: every view says so (the server's wait runs out). */
  busyAfterF8 = false;
  /** F8's act fails with this, SAP busy after it: SAP GUI's host waited its 60 s for the step (an ACDOCA selection, M5 checks). */
  f8Error?: string;
  /** A clock in ms that each F8 moves on by `f8Ms` (the server's clock in tests of readTable's time budget). */
  ms = 0;
  f8Ms = 0;
  /** Each move of the field list to another page: SAP GUI's roundtrip and read of the screen (0.6 s on ECC, M5 checks). */
  pageMs = 0;
  /** How often the field list was moved to another page. */
  scrolls = 0;
  /** Each okcode moves the clock on by this (a slow system: SE16N's start takes the call's time). */
  okcodeMs = 0;
  /** SAP busy from the act this says yes to: a step after it is not judged (the server's wait runs out). */
  busyAfter?: (a: Action) => boolean;
  /** A read of the screen while SAP is busy never answers (SAP GUI's host stuck in its call, a selection running on). */
  hangWhileBusy = false;
  /** Reads of the screen while SAP was busy. */
  busyLooks = 0;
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
            `${LIST}/ctxtGS_SELFIELDS-HIGH[3,${r}]  field  To value = "${this.high.get(f) ?? ""}"  (edit)`,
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
        ...this.hits.map((r, i) => `  row ${i}: ${d.fields.map((f) => (d.dates?.includes(f) && r[f] ? inFormat(r[f] as string, this.dateFormat) : (r[f] ?? ""))).join(" | ")}`),
      );
    }
    if (this.status) out.push(`wnd[0]/sbar  status  ${this.status}`);
    if (this.busy) out.unshift("NOTE SAP is still working on a step: the screen below may change");
    return out.join("\n");
  }

  async look(o: LookOptions): Promise<string> {
    if (this.busy) this.busyLooks++;
    if (this.busy && this.hangWhileBusy) return new Promise<string>(() => {});
    const full = this.view();
    if (!o.id) return o.compact ? compact(full) : full;
    const id = [LIST, GRID].find((x) => x === o.id || x.endsWith(`/${o.id}`) || (o.id === "cntlRESULT_LIST/shell" && x === GRID));
    if (!id || !controlBlock(full, id)) throw new ActionError(`No control "${o.id}" on this screen.`);
    if (!o.rows) return compact(controlBlock(full, id) as string, { maxChars: 0, screen: full });
    const source = {
      scrollTo: async (row: number) => {
        if (id !== LIST) return;
        const to = Math.max(0, Math.min(row, (this.def()?.fields.length ?? 0) - this.visible));
        if (to !== this.first) {
          this.scrolls++;
          this.ms += this.pageMs;
        }
        this.first = to;
      },
      block: async () => {
        const now = this.view();
        const block = controlBlock(now, id);
        return block === undefined ? undefined : { block, screen: now };
      },
    };
    return readRows(source, o.id, o.rows.from, o.rows.to, o.cols, { block: controlBlock(full, id) as string, screen: full }, o.until);
  }

  private run(a: Action): string {
    this.acts.push(a);
    const key = a.do === "key" ? String(a.key) : "";
    if (a.do === "okcode") {
      const t = /^\/n(\S*)$/i.exec(String(a.value))?.[1]?.toUpperCase() ?? "";
      this.status = "";
      this.closed = false;
      this.ms += this.okcodeMs;
      if (t === "SE16N") {
        this.screen = "sel";
        this.transaction = "SE16N";
        this.loaded = false;
        this.low.clear();
        this.high.clear();
        this.max = "500";
        this.first = 0;
      } else {
        this.screen = "start";
        this.transaction = t || "SMEN";
      }
      return `okcode ${a.value}`;
    }
    if (this.screen === "sel" && a.do === "set" && this.closed) throw new ActionError(`${String(a.id)} is read-only`);
    if (this.screen === "sel" && a.do === "set" && /GD-TAB$/.test(String(a.id))) {
      this.tab = String(a.value ?? "");
      return "set table";
    }
    if (this.screen === "sel" && a.do === "set" && /GD-MAX_LINES$/.test(String(a.id))) {
      this.max = String(a.value ?? "");
      return "set max";
    }
    if (this.screen === "sel" && a.do === "set" && /SE16NSELFIELDS_TC$/.test(String(a.id)) && typeof a.row === "number" && ["LOW", "HIGH"].includes(String(a.col).toUpperCase())) {
      const f = this.def()?.fields[a.row];
      if (!f) throw new ActionError(`row ${a.row}: no such row`);
      if (this.stuckOneUp && (a.row < this.first || a.row >= this.first + this.visible)) {
        if (a.row === this.first - 1 && this.low.size + this.high.size > 0)
          throw new ActionError(`row ${a.row} of ${LIST} could not be scrolled into view (the table shows rows ${this.first} to ${this.first + this.visible - 1}).`);
        this.first = Math.max(0, Math.min(a.row, (this.def()?.fields.length ?? 0) - this.visible));
      }
      (String(a.col).toUpperCase() === "LOW" ? this.low : this.high).set(f, String(a.value ?? ""));
      return `set row ${a.row}`;
    }
    if (this.screen === "sel" && (key === "0" || key === "Enter")) {
      this.loaded = !!this.def();
      this.status = this.loaded ? "" : `E: Table ${this.tab} is not in the ABAP Dictionary`;
      this.closed = !this.loaded;
      return "key Enter";
    }
    if (this.screen === "sel" && (key === "8" || key === "F8")) this.ms += this.f8Ms;
    if (this.screen === "sel" && (key === "8" || key === "F8") && this.f8Error) {
      this.busy = true;
      throw new Error(this.f8Error);
    }
    if (this.screen === "sel" && (key === "8" || key === "F8") && this.loaded && this.busyAfterF8) {
      this.busy = true;
      return "key F8";
    }
    if (this.screen === "sel" && (key === "8" || key === "F8") && this.loaded) {
      const d = this.def() as FakeTable;
      const fields = [...new Set([...this.low.keys(), ...this.high.keys()])].filter((f) => this.low.get(f) || this.high.get(f));
      this.f8s.push(fields.map((f) => [f, this.low.get(f) ?? "", this.high.get(f) ?? ""]));
      // A date field takes a date in the user's format, and nothing else (no "*", no ">=").
      for (const f of fields.filter((x) => d.dates?.includes(x)))
        for (const typed of [this.low.get(f), this.high.get(f)])
          if (typed && !fromFormat(typed, this.dateFormat)) {
            this.status = `E: Invalid date format; enter the date in the format ${this.dateFormat}`;
            this.closed = true;
            return "key F8";
          }
      const internal = (f: string, typed: string) => (d.dates?.includes(f) ? (fromFormat(typed, this.dateFormat) as string) : typed);
      const match = (v: string, want: string) => (want.includes("*") ? new RegExp(`^${want.split("*").map((x) => x.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`).test(v) : v === want);
      const all = d.rows.filter((r) =>
        fields.every((f) => {
          const low = this.low.get(f) ?? "";
          const high = this.high.get(f) ?? "";
          const v = r[f] ?? "";
          if (high) return v >= internal(f, low) && v <= internal(f, high);
          return match(v, internal(f, low));
        }),
      );
      this.hits = all.slice(0, Number(this.max) || 500);
      if (!this.hits.length) {
        this.status = this.noHit;
        this.closed = this.noHit.startsWith("E:");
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
      act: async (a) => {
        const r = self.run(a);
        if (self.busyAfter?.(a)) self.busy = true;
        return r;
      },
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
