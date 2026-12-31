/**
 * SAP_MASK_FIELDS: values of listed fields kept out of everything the server, the CLI and the SDK's runner
 * write or answer (docs/security.md, "Masked fields").
 *
 *   SAP_MASK_FIELDS=PA0008-BETRG,BSEG-WRBTR,IBAN,"Annual Salary"
 *
 * An entry names a field by its DDIC name (`PA0008-BETRG`, or the field alone, `BETRG`), its screen id or
 * handle (`txtQ0008-BET01`, a Fiori id or a part of it between `::`), its label (`Annual Salary`) or a table or
 * grid column (its title or its id). `*` matches any characters (`Q0008-BET*`). Case and spaces do not count: the
 * label "Net Value" names Fiori's property `NetValue` too; a blank beside `*` does ("Net *" is no "Network").
 *
 * Masking runs on what goes out, never on what the guard reads: a driver's `look` and `assess` are unchanged, so
 * every verdict is the same with and without the list (test/guard/mask.test.ts). The masker:
 * - replaces the value of a listed field, cell or column in each view line with MASKED (`text`);
 * - learns each value it hid (3 characters or longer) and hides it wherever it appears again: a window title, the
 *   status bar, a note, a list line it could not place;
 * - hides a value typed into a listed field (`action`) and learns it;
 * - learns, from the views it is shown, which ids carry a listed label, so a typed value is hidden by its id.
 * Values shorter than 3 characters are hidden in their own field and column only. A caption (a field's name, a
 * button, a column title) is no value: it is never learned, and a learned single word is not hidden in it. Nor is a
 * currency or a unit (units.ts): of "71.00 USD" the amount is learned, not "USD".
 *
 * MASKED is never a value either: `normalizeAction` refuses an action that holds it, and so does every driver's `act`
 * (`watch`), whether a list is set or not. A recording keeps a variable in its place (view/format.ts `maskTest`).
 */
import { createHash } from "node:crypto";
import { idSegments, names } from "../core/ids.js";
import { legendColumns } from "../core/reads.js";
import { type Action, ActionError, type Driver } from "../core/types.js";
import { amountOf, isUnit } from "./units.js";

/** What a hidden value reads as: the same whatever the value, so its length and its changes say nothing. */
export const MASKED = "[masked]";

/** Learned values below this length are hidden only where their field is known: "1" or "EU" would hit everything. */
const LEARN_MIN = 3;
/** Learned values kept at most (the newest win): enough for long grids, small enough to stay fast. */
const LEARN_MAX = 5000;

/** The entries of SAP_MASK_FIELDS: separated by commas or new lines; a "quoted entry" may hold a comma. */
export function parseMaskFields(value: string | undefined): string[] {
  const out: string[] = [];
  const s = value ?? "";
  let cur = "";
  let quoted = false;
  for (const ch of s) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && (ch === "," || ch === "\n" || ch === ";")) (out.push(cur), (cur = ""));
    else cur += ch;
  }
  out.push(cur);
  return [...new Set(out.map(norm).filter(Boolean))];
}

/** Lower case, one space, no outer blanks, no trailing colon: "Annual  Salary:" is "annual salary". */
function norm(s: string): string {
  return withoutEnd(s.split(/\s+/).filter(Boolean).join(" "), " :").toLowerCase();
}

// Scans, not patterns, where a text of SAP's could make a pattern slow (a long run of blanks or brackets).

/** The text without any of `chars` at its end. */
function withoutEnd(s: string, chars: string): string {
  let end = s.length;
  while (end > 0 && chars.includes(s[end - 1] as string)) end--;
  return s.slice(0, end);
}

/** The text without "*" and closing brackets that nothing opens at its end: "4711)" is "4711", "Supplies Ltd (SUPP-01)" keeps its own. */
function withoutOpenEnd(s: string): string {
  const unopened = new Set<number>();
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "(") depth++;
    else if (s[i] === ")") depth ? depth-- : unopened.add(i);
  }
  let end = s.length;
  while (end > 0 && (s[end - 1] === "*" || unopened.has(end - 1))) end--;
  return s.slice(0, end);
}

/** An id without its cell index: "txtX-Y[2,0]" is "txtX-Y". */
function withoutCell(id: string): string {
  const at = id.endsWith("]") ? id.lastIndexOf("[") : -1;
  return at < 0 ? id : id.slice(0, at);
}

/** What stands between an opening mark and the last closing one: `"a"  (read-only)`, `[a] (typed)`; the text itself without them. */
function between(s: string, open: string, close: string): string {
  const end = s.startsWith(open) ? s.lastIndexOf(close) : -1;
  return end > 0 ? s.slice(1, end) : s;
}

/** Does this value hold the placeholder: a string, or open's key object? */
export function holdsPlaceholder(v: unknown): boolean {
  if (typeof v === "string") return v.includes(MASKED);
  return !!v && typeof v === "object" && Object.values(v).some(holdsPlaceholder);
}

/** Refuses an action that holds the placeholder: what an answer hid is not the field's value, and must never reach SAP. */
export function refusePlaceholder(action: object): void {
  if (!Object.values(action).some(holdsPlaceholder)) return;
  throw new ActionError(`Not sent: "${MASKED}" stands for a value that SAP_MASK_FIELDS hides, it is not the value. Give the real value, or ask the person for it (a replay: --var <name>=<value>).`);
}

const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * A check's pattern of digits by their count and the marks between them, no letter or digit of its own: a date's or a
 * time's shape (`^\d{2}\.\d{2}\.\d{4}$`, record/propose.ts). It holds no value.
 */
const SHAPE = /^\^?(?:\\d(?:\{\d+\})?|\\[./: -]|[/: -])+\$?$/;

/** SAP GUI's type prefixes of a field id: "txtQ0008-BET01" is the field Q0008-BET01. */
const TYPE_PREFIX = /^(?:txt|ctxt|cmb|chk|rad|lbl|pwd|cntl|tbl|btn)(?=[A-Z0-9_/])/i;

/**
 * The container that names a control of its own and the control's handle, of an id that ends in "shell" (which names
 * none): "wnd[0]/usr/cntlNOTE/shellcont/shell" is in "cntlNOTE", with the handle "cntlNOTE/shell".
 */
function shellOf(id: string): { container: string; handle: string } | undefined {
  const segs = idSegments(id);
  if (segs.length < 2 || segs.at(-1) !== "shell") return undefined;
  const at = segs.findLastIndex((s) => /^cntl./i.test(s));
  if (at < 0) return undefined;
  return { container: segs[at] as string, handle: [...segs.slice(at, -1).filter((s) => s !== "shell" && s !== "shellcont"), "shell"].join("/") };
}

/** The names an id stands for: whole, its last segment, without a cell index, without its type prefix, the field after "-", its container (a "shell"), Fiori parts. */
export function idNames(id: string): string[] {
  const out = new Set<string>();
  const add = (x: string | undefined) => {
    const v = (x ?? "").trim();
    if (v) out.add(v.toLowerCase());
  };
  const whole = id.replace(/^#/, "");
  add(whole);
  const last = whole.slice(whole.lastIndexOf("/") + 1);
  add(last);
  const noCell = withoutCell(last);
  add(noCell);
  const field = noCell.replace(TYPE_PREFIX, "");
  add(field);
  // "Q0008-BET01": the field alone, as a grid column names it.
  if (field.includes("-")) add(field.slice(field.lastIndexOf("-") + 1));
  const shell = shellOf(whole);
  if (shell) for (const n of [shell.handle, shell.container, shell.container.slice(4)]) add(n);
  // Fiori ids: "fe::ObjectPage::FieldGroup::NetAmount::Field" and "PurchaseOrderNetAmount::Value", with UI5's own part after them.
  for (const part of whole.split(/::|--/)) {
    add(part);
    add(part.replace(/-(?:inner|content|input|text|display)$/, ""));
  }
  return [...out];
}

/** The names a control seen with a listed label is known by again: whole, its last segment, without cell index or type prefix; a "shell" by its handle. */
function ownNames(whole: string): string[] {
  const last = whole.slice(whole.lastIndexOf("/") + 1);
  if (last === "shell") return [whole, shellOf(whole)?.handle ?? whole];
  const noCell = withoutCell(last);
  return [whole, last, noCell, noCell.replace(TYPE_PREFIX, "")];
}

/** A part of a line: a caption (a label, a button, a column title) or text that may hold a value. */
interface Part {
  t: string;
  caption?: boolean;
  /** An id and what kind of line it is: as it is, whatever numbers it holds. */
  raw?: boolean;
}
const val = (t: string): Part => ({ t });
const cap = (t: string): Part => ({ t, caption: true });
const raw = (t: string): Part => ({ t, raw: true });

/**
 * The masker of one process. One list; the values it learned are shared by every sink, so a value hidden in an
 * answer is hidden in the ledger, a trace and a report too.
 */
export class Masker {
  private readonly exact = new Set<string>();
  private readonly globs: RegExp[] = [];
  /** The entries without their blanks: a label "Net Value" names the property Fiori writes "NetValue". */
  private readonly joined = new Set<string>();
  private readonly joinedGlobs: RegExp[] = [];
  /** Entries that are DDIC names: their field part names a grid column too ("VBAK-NETWR" -> NETWR). */
  private readonly fields = new Set<string>();
  /** Entries that are a path of SAP GUI ("wnd[0]/usr/cntlNOTE/shellcont/shell", "cntlSPLIT/shellcont[1]/shell"). */
  private readonly paths: string[];
  /** Ids seen on a line whose label is listed: an action on them types a listed value. */
  private readonly ids = new Set<string>();
  /** Fiori charts seen, by id: does their data have a listed property? */
  private readonly charts = new Map<string, boolean>();
  private readonly learned = new Set<string>();
  /** The lines learned of texts of several lines, apart: a long text pushes out no field's value. */
  private readonly learnedLines = new Set<string>();
  /** Every learned value by its first 3 characters, then by its length, longest first: one look per length, however many there are. */
  private readonly byStart = new Map<string, { length: number; values: Set<string> }[]>();
  /** The table, grid or tree last seen per id: a diff answer gives rows without their head, or says "as before". */
  private readonly tables = new Map<string, Table>();
  /** The columns of a Fiori row, by its id: a diff answer gives the row alone. */
  private readonly rowTables = new Map<string, Table>();

  constructor(readonly entries: readonly string[]) {
    this.paths = entries.filter((e) => !e.includes("*") && (e.startsWith("wnd[") || /.\/shell$/.test(e)));
    const glob = (e: string) => new RegExp(`^${e.split("*").map(escRe).join(".*")}$`, "i");
    for (const e of entries) {
      // A blank goes only between two other characters: "* Value" stays a label that ends in " Value", not every "::Value".
      const j = e.replace(/(?<=[^*\s]) +(?=[^*\s])/g, "");
      if (e.includes("*")) (this.globs.push(glob(e)), j !== e && this.joinedGlobs.push(glob(j)));
      else (this.exact.add(e), this.joined.add(j));
      const dash = e.lastIndexOf("-");
      if (dash > 0 && !e.includes(" ")) this.fields.add(e.slice(dash + 1));
    }
  }

  /** Is anything listed? Without a list the masker returns what it is given. */
  get on(): boolean {
    return this.entries.length > 0;
  }

  /** Which list this is, without its entries: a picture boxed by another list is not taken for one of this. */
  get listHash(): string {
    return createHash("sha256").update([...this.entries].sort().join("\n")).digest("hex").slice(0, 16);
  }

  private hit(name: string): boolean {
    // "Amount*": a required field's label as some screens write it. Blanks do not count: "Net Value" is "NetValue".
    return [norm(name), norm(withoutEnd(name.trim(), " :*"))].some((n) => {
      if (!n) return false;
      if (this.exact.has(n) || this.globs.some((g) => g.test(n))) return true;
      const j = n.replaceAll(" ", "");
      return this.joined.has(j) || this.joinedGlobs.some((g) => g.test(j));
    });
  }

  /** Does this id or handle name a listed field (by its names, or a label seen beside it)? */
  listedId(id: string | undefined): boolean {
    if (!this.on || !id) return false;
    if (idNames(id).some((n) => this.hit(n))) return true;
    // Listed by its whole id, or by a handle that names it: the full and the compact view write it differently.
    if (this.paths.some((p) => names(id.toLowerCase(), p) || names(p, id.toLowerCase()))) return true;
    // An id seen beside a listed label, or a part of it (a UI5 control's "<id>-text", "<id>-inner").
    const whole = id.replace(/^#/, "").toLowerCase();
    if (ownNames(whole).some((n) => this.ids.has(n))) return true;
    for (let at = whole.lastIndexOf("-"); at > 0; at = whole.lastIndexOf("-", at - 1)) if (this.ids.has(whole.slice(0, at))) return true;
    return false;
  }

  /** Is this label or column title listed? */
  listedLabel(label: string | undefined): boolean {
    return this.on && !!label && this.hit(label);
  }

  /** A table or grid column, by its title or its id (a DDIC entry's field part names it too). */
  listedColumn(title: string | undefined, id?: string): boolean {
    if (!this.on) return false;
    if (this.listedLabel(title)) return true;
    if (!id) return false;
    return this.listedId(id) || this.fields.has(norm(id));
  }

  /**
   * Is the cell an action or a check names listed: "col" (a title, an id or its number) of a table or grid, or a cell's
   * own id? The column is looked up in the table as it was last seen, so the list may name it another way than `col`.
   */
  listedCell(id: string | undefined, col?: unknown): boolean {
    if (!this.on) return false;
    const base = withoutCell(lastOf(id ?? ""));
    const own = id !== undefined && base !== lastOf(id);
    if (id && own && (this.cellColumn(id) || [...this.tables.values()].some((t) => t.cols.some((c) => c?.id === base && this.listedColumn(c.title, c.id))))) return true;
    if (typeof col !== "string" && typeof col !== "number") return false;
    const c = String(col);
    if (this.listedColumn(c, c)) return true;
    const bare = (x: string) => x.replace(TYPE_PREFIX, "").toLowerCase();
    const known = this.tableOf(id ?? "") ?? this.tableOf((id ?? "").slice(0, Math.max(0, (id ?? "").lastIndexOf("/"))));
    // No table known by that id: any table seen with that column.
    for (const t of known ? [known] : this.tables.values()) {
      const named = t.cols.filter((x) => x && ((x.id && bare(x.id) === bare(c)) || norm(x.title) === norm(c) || norm(bareTitle(x.title)) === norm(c)));
      const cols = !named.length && known && /^\d+$/.test(c) ? [t.cols[Number(c)]] : named;
      if (cols.some((x) => x && this.listedColumn(x.title, x.id))) return true;
    }
    return false;
  }

  /** Is the field of this id or label listed? */
  listed(id: string | undefined, label?: string): boolean {
    return this.listedId(id) || this.listedLabel(label);
  }

  /**
   * Hides `value` wherever it appears from now on (3 characters or longer; a currency or a unit alone is not). True when
   * it is hidden so, now or before; false when it is hidden in its own field and column only, if at all.
   */
  learn(value: unknown): boolean {
    return this.learnIn(this.learned, value);
  }

  private learnIn(store: Set<string>, value: unknown): boolean {
    if (!this.on || typeof value !== "string") return false;
    const v = value.trim();
    if (v.length < LEARN_MIN || v === MASKED || !/[\p{L}\p{N}]/u.test(v)) return false;
    if (this.learned.has(v) || store.has(v)) return true;
    if (isUnit(v)) return false;
    // A line of a text that is a field's value too is kept as that.
    if (!this.learnedLines.delete(v)) this.index(v);
    store.add(v);
    if (store.size > LEARN_MAX) this.forget(store, store.values().next().value as string);
    // "Example Supplies Ltd (SUPP-01)", as Fiori writes a text with its key: each stands alone elsewhere.
    const both = /^(\S.*\S) \(([^()]+)\)$/.exec(v);
    if (both) (this.learnIn(store, both[1]), this.learnIn(store, both[2]));
    this.learnIn(store, amountOf(v));
    return true;
  }

  private index(v: string): void {
    const start = v.slice(0, LEARN_MIN);
    const lengths = this.byStart.get(start) ?? [];
    const same = lengths.find((l) => l.length === v.length);
    if (same) return void same.values.add(v);
    this.byStart.set(start, [...lengths, { length: v.length, values: new Set([v]) }].sort((a, b) => b.length - a.length));
  }

  /**
   * A text of several lines: whole, and each line, as another view shows them (on one line, blanks as one). `part`: it
   * is a part of such a text, though it is one line.
   */
  private learnText(text: string, part = false): void {
    const lines = text.split(/\r\n?|\n/);
    const store = part || lines.length > 1 ? this.learnedLines : this.learned;
    for (const l of lines.length > 1 ? [text, ...lines] : lines) (this.learnIn(store, l), this.learnIn(store, oneBlank(l)));
  }

  /** A filter's token: its value without the operator too ("=4711", "!(=4711)", "10...20"), as the page shows it elsewhere. */
  private learnToken(v: string): void {
    this.learn(v);
    for (const part of v.split("...")) this.learn(withoutOpenEnd(part.replace(/^[!(=<>*]+/, "")));
  }

  private forget(store: Set<string>, v: string): void {
    store.delete(v);
    const start = v.slice(0, LEARN_MIN);
    const lengths = this.byStart.get(start) ?? [];
    lengths.find((l) => l.length === v.length)?.values.delete(v);
    const left = lengths.filter((l) => l.values.size);
    if (left.length) this.byStart.set(start, left);
    else this.byStart.delete(start);
  }

  /** An id seen with a listed label: whole, its last segment, without cell index or type prefix (not its Fiori parts, "Value" is everyone's). */
  private remember(id: string): void {
    for (const n of ownNames(id.replace(/^#/, "").toLowerCase())) if (n) this.ids.add(n);
  }

  /**
   * The text with every learned value hidden, as a whole word (not inside a longer number or word). In a caption only
   * values with a digit or of several words: a one-word value ("Complete") is also a word of field names ("Complete dlv.").
   * `code`: a text of code, where "_" and "$" join a one-word value without a digit to the word beside it (CODE_WORD).
   */
  private hideLearned(text: string, caption = false, spare = true, code = false): string {
    if (!this.byStart.size || text.length < LEARN_MIN || text === MASKED) return text;
    let out = "";
    let from = 0;
    let places: [number, number][] | undefined;
    for (let i = 0; i + LEARN_MIN <= text.length; i++) {
      const known = this.byStart.get(text.slice(i, i + LEARN_MIN));
      if (!known) continue;
      // "\\n" written as two characters (an editor's text on one line, a string of code) ends a line: its "n" is no letter.
      const before = i > 1 && /^\\[nrt]$/.test(text.slice(i - 2, i)) ? "" : i > 0 ? charBefore(text, i) : "";
      if (WORD.test(before)) continue;
      let v: string | undefined;
      for (const { length, values } of known) {
        const x = text.slice(i, i + length);
        if (!values.has(x)) continue;
        const word = code && !/[\d\s]/.test(x) ? CODE_WORD : WORD;
        if (word.test(before) || word.test(charAt(text, i + length)) || (caption && !/[\d\s]/.test(x))) continue;
        v = x;
        break;
      }
      if (!v) continue;
      // Not inside an id, a row's number or a screen's: the agent could not name that control or row any more.
      places ??= spare ? Array.from(text.matchAll(PLACES), (m) => [m.index, m.index + m[0].length]) : [];
      if (places.some(([a, b]) => a <= i && i + v.length <= b)) continue;
      out += text.slice(from, i) + MASKED;
      from = i + v.length;
      i = from - 1;
    }
    return from ? out + text.slice(from) : text;
  }

  /**
   * A text that may hold views (an answer, a note, a trace's screen): each line of a listed field, cell or column
   * with its value hidden, then every learned value hidden.
   */
  text(text: string): string {
    if (!this.on || !text) return text;
    // Every line first: a value learned from a field hides it in a title above.
    return this.lines(text)
      .map((parts) => parts.map((p) => (p.raw ? p.t : this.hideLearned(p.t, p.caption))).join(""))
      .join("\n");
  }

  /**
   * Code (an exported test, a saved workflow, a code draft): learned values hidden only in its string literals,
   * comments, regular expressions and numbers, and a value typed into a listed field by an SDK call
   * (`sap.set(id, "...")`); its names and import paths stay, so it still reads as code. `generated`: code written from a
   * recording that maskTest masked already, whose template has words and numbers of its own ("test", "Error", a
   * timeout): its numbers stay, and a one-word value without a digit is not hidden there, as in a caption.
   */
  maskCode(src: string, lang: CodeLang = "ts", generated = false): string {
    if (!this.on || !src) return src;
    const code = src.split("\n").map((l) => this.typedCalls(l)).join("\n");
    let out = "";
    let from = 0;
    // A number in code a person or the agent wrote may be a value (`toBe(61234)`); one in generated code is the
    // template's (a timeout): maskTest made each value of the recording a variable.
    for (const [a, b] of codeTexts(code, lang, !generated)) {
      out += code.slice(from, a) + this.hideLearned(code.slice(a, b), generated, true, true);
      from = b;
    }
    return out + code.slice(from);
  }

  /** Does this text hold a value that is hidden (for a sink that cannot replace it, such as a picture)? */
  hides(text: string): boolean {
    return this.on && this.text(text) !== text;
  }

  /**
   * Does a text drawn on the screen hold a learned value? For a screenshot's boxes (surfaces/browser/mask.ts, surfaces/sapgui/mask.ts):
   * nobody acts by a picture, so ids and row numbers are not spared.
   */
  holds(text: string | undefined, caption = false): boolean {
    return this.on && !!text && this.hideLearned(text, caption, false) !== text;
  }

  /** Does this Fiori chart show a listed property? undefined: no view gave its data. */
  chart(id: string): boolean | undefined {
    return this.charts.get(id.toLowerCase());
  }

  /** Reads a view only to learn its listed values and ids; the view itself is left as it is (a driver's look). */
  learnView(view: string): void {
    if (this.on && view) this.lines(view);
  }

  /**
   * An action with the value typed into a listed field hidden (and learned). A reference to a variable (`${name}`)
   * stays: it is no value, and a replay asks for it. So does an empty value: a field cleared holds nothing to hide.
   */
  action<A extends Action | Record<string, unknown>>(a: A): A {
    if (!this.on || !a || typeof a !== "object") return a;
    const out: Record<string, unknown> = { ...a };
    let hid = false;
    const hide = (o: Record<string, unknown>, k: string) => {
      const v = o[k];
      if (v === undefined || v === null || v === "" || typeof v === "boolean" || typeof v === "object" || (typeof v === "string" && isVariable(v))) return;
      this.learnText(String(v));
      o[k] = MASKED;
      hid = true;
    };
    const id = typeof a.id === "string" ? a.id : undefined;
    // A check of a listed field by a date's shape: no value to hide or learn (one learned would drop every such check).
    const shape = a.op === "matches" && typeof a.value === "string" && SHAPE.test(a.value);
    if (!shape && (this.listedId(id) || (typeof a.label === "string" && this.listedLabel(a.label)) || this.listedCell(id, a.col))) for (const k of ["value", "key"]) hide(out, k);
    // open's key by its properties: {"Employee":"1001"}.
    if (a.key && typeof a.key === "object" && !Array.isArray(a.key)) {
      const key = { ...(a.key as Record<string, unknown>) };
      for (const k of Object.keys(key)) if (this.listedId(k)) hide(key, k);
      out.key = key;
    }
    // An app's address with its parameters or its object's key: "#PurchaseOrder-manage?PurchaseOrder=4500000001".
    if (a.do === "open" && typeof a.app === "string") {
      out.app = a.app.replace(APP_PARAMETER, (all, lead: string, name: string, quote: string, v: string) => {
        if (!v || v.startsWith("${") || v.includes(MASKED) || !this.listedId(name)) return all;
        this.learn(v);
        this.learn(decoded(v));
        hid = true;
        return `${lead}${name}=${quote}${MASKED}`;
      });
    }
    // A command that fills fields: "/*XD03 RF02D-KUNNR=1001;".
    if (a.do === "okcode" && typeof a.value === "string" && !hid)
      out.value = a.value
        .split(";")
        .map((part) => {
          const eq = part.indexOf("=");
          const v = part.slice(eq + 1);
          if (eq < 0 || !v || isVariable(v) || !this.listedId(part.slice(0, eq).split(/\s/).at(-1))) return part;
          this.learn(v);
          hid = true;
          return `${part.slice(0, eq)}=${MASKED}`;
        })
        .join(";");
    return hid ? (out as A) : a;
  }

  /**
   * Any JSON value with every string masked (`text`) and every action-like object (an `id` and a `value`) as
   * `action` hides it. A step's `action`, a ledger entry, a lock entry, a test result. What only names a place (a
   * transaction, a program, a system, a SAP GUI id) stays, and a label is a caption. `data`: SAP's data (an OData
   * answer), which names no control or place: every string is a text there, an `id` too (`__metadata.id` holds the key).
   * A number that is a learned value is MASKED too, but for one that counts or places something (COUNTS).
   */
  json<T>(value: T, data = false): T {
    if (!this.on) return value;
    // Actions first, anywhere: their typed values are learned before any text is masked.
    const seen = new WeakSet<object>();
    const learnActions = (v: unknown): void => {
      if (!v || typeof v !== "object" || seen.has(v) || !(Array.isArray(v) || plain(v))) return;
      seen.add(v);
      if (Array.isArray(v)) return v.forEach(learnActions);
      const o = v as Record<string, unknown>;
      if (typeof o.do === "string" || ("id" in o && "value" in o)) this.action(o);
      Object.values(o).forEach(learnActions);
    };
    learnActions(value);
    // `counts`: the number stands under a key of this server that counts or places. `own`: a person or SAP named the keys.
    const walk = (v: unknown, name = "", counts = false, own = data): unknown => {
      if (typeof v === "number") return !counts && this.hidesNumber(v) ? MASKED : v;
      if (typeof v === "string") {
        if (data) return this.text(v);
        if (PLACE.has(name) && PLACE_VALUE.test(v)) return v;
        const id = name === "id" || name === "handle";
        return id && GUI_ID.test(v) ? v : id || name === "label" ? this.hideLearned(v, true) : this.text(v);
      }
      if (!v || typeof v !== "object") return v;
      if (Array.isArray(v)) return v.map((x) => walk(x, "", counts, own));
      // A Date, a Buffer, a RegExp: as it is (JSON data has none; a run's config has RegExps).
      if (!plain(v)) return v;
      const o = v as Record<string, unknown>;
      const masked = typeof o.do === "string" || ("id" in o && "value" in o) ? this.action(o) : o;
      const out: Record<string, unknown> = {};
      // Names a person chose (an output called "number") say nothing of what the value is.
      // The label of a cell, a link or a text is the text it shows: a value.
      const shown = typeof o.label === "string" && ((typeof o.id === "string" && CELL_END.test(o.id)) || VALUE_TYPE.test(String(o.type ?? "")));
      const named = own || NAMED_BY_USER.has(name);
      // A key's own number (`{"do":"key","key":113}`) says which key it is.
      for (const [k, x] of Object.entries(masked)) out[k] = walk(x, NAMED_BY_USER.has(name) || (k === "label" && shown) ? "" : k, !named && (COUNTS.test(k) || (k === "key" && o.do === "key")), named);
      return out;
    };
    return walk(value) as T;
  }

  /** Is this number a learned value, as its text would be? One of 1 or 2 digits is not hidden outside its field. */
  private hidesNumber(v: number): boolean {
    const digits = String(Math.abs(v));
    return Number.isFinite(v) && digits.replace(/\D/g, "").length >= LEARN_MIN && [digits, String(v)].some((x) => this.learned.has(x) || this.learnedLines.has(x));
  }

  /**
   * Data by property name, as an OData read gives it (act/odata.ts): the value of each listed property is MASKED and
   * learned (a property is named as a column is: "NetAmount" by the label "Net Amount", "Netwr" by VBAK-NETWR), then
   * every learned value is hidden in the other strings (`json`). A boolean, null or "" stays: it shows no value.
   */
  data<T>(value: T): T {
    if (!this.on) return value;
    const shows = (x: unknown) => (typeof x === "string" && x !== "") || typeof x === "number" || typeof x === "bigint";
    /** Learns every value under a listed property that holds an object or an array (an address, a bank account). */
    const learnAll = (x: unknown): void => {
      if (shows(x)) this.learn(String(x));
      else if (x && typeof x === "object") Object.values(x as Record<string, unknown>).forEach(learnAll);
    };
    const walk = (v: unknown): unknown => {
      if (Array.isArray(v)) return v.map(walk);
      if (!v || typeof v !== "object" || !plain(v)) return v;
      const out: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
        const whole = !!x && typeof x === "object";
        if ((shows(x) || whole) && this.listedColumn(k, k)) {
          learnAll(x);
          out[k] = MASKED;
        } else out[k] = walk(x);
      }
      return out;
    };
    return this.json(walk(value) as T, true);
  }

  /**
   * An OData address as a person reads it, with every value hidden in a part of it that names a listed property: a
   * segment with its key (`A_Employee(PersonnelNumber='1001',Salary=5000)`), a query option's value (`Salary gt 5000`,
   * `5000 lt Salary`, `substringof('5000', Salary)`, `Salary in (5000, 6000)`), the whole value of an option named as a
   * listed property (`?Salary=5000`); then every learned value. A value compared with the listed property is learned.
   * `root`, the service root, given when a key property may be listed (act/odata.ts): below it every value of the path
   * is hidden, a key written without its name (`A_Employee('1001')`) too.
   */
  odataPath(path: string, root?: string): string {
    if (!this.on) return path;
    const decoded = decodedPart;
    const listed = (t: OdataToken | undefined) => t?.kind === "name" && this.listedColumn(t.text, t.text);
    const part = (raw: string, all = false) => {
      const tokens = odataTokens(decoded(raw));
      if (!all && !tokens.some(listed)) return tokens.map((t) => t.text).join("");
      // A value compared with a listed property, either side ("Salary gt 5000", "5000 lt Salary", "Salary=5000"), is learned.
      const words = tokens.filter((t) => t.kind !== "blank");
      words.forEach((t, i) => {
        const op = words[i + 1];
        const compares = !!op && (op.text === "=" || COMPARE.has(op.text));
        const value = (x: OdataToken | undefined) => x?.kind === "string" || x?.kind === "number";
        if (compares && listed(t) && value(words[i + 2])) this.learn(unquoted((words[i + 2] as OdataToken).text));
        if (compares && value(t) && listed(words[i + 2])) this.learn(unquoted(t.text));
      });
      return tokens.map((t) => (t.kind === "string" || t.kind === "number" ? MASKED : t.text)).join("");
    };
    // Each segment of the path (its key) and each query option's value on its own: "$filter=" names an option, no property.
    const at = path.indexOf("?");
    const p = at < 0 ? path : path.slice(0, at);
    const below = root !== undefined && p.startsWith(`${root}/`) ? root.length : -1;
    const segments = below < 0 ? p.split("/").map((s) => part(s)) : [...p.slice(0, below).split("/").map((s) => part(s)), ...p.slice(below + 1).split("/").map((s) => part(s, true))];
    const option = (kv: string) => {
      if (!kv.includes("=")) return decoded(kv);
      const k = decoded(kv.slice(0, kv.indexOf("=")));
      const v = kv.slice(kv.indexOf("=") + 1);
      // An option named as a listed property (a filter taken for an option, a function's parameter): its whole value.
      if (!this.listedColumn(k, k)) return `${k}=${part(v)}`;
      this.learn(unquoted(decoded(v)));
      return `${k}=${MASKED}`;
    };
    const options = at < 0 ? [] : path.slice(at + 1).split("&").map(option);
    return this.hideLearned(`${segments.join("/")}${at < 0 ? "" : `?${options.join("&")}`}`);
  }

  /** The values written in an OData path below its service root (its keys): what `hiding` hides in a text about it. */
  odataValues(path: string, root: string): string[] {
    const at = path.indexOf("?");
    const p = at < 0 ? path : path.slice(0, at);
    if (!this.on || !p.startsWith(`${root}/`)) return [];
    const values = p.slice(root.length + 1).split("/").flatMap((s) => odataTokens(decodedPart(s)).filter((t) => t.kind === "string" || t.kind === "number"));
    return values.map((t) => unquoted(t.text));
  }

  /** `text` with each of `values` hidden where it stands as a whole word, as a learned value is, without learning it. */
  hiding(text: string, values: readonly string[]): string {
    if (!this.on || !values.length) return text;
    const once = new Masker(this.entries);
    for (const v of values) once.learn(v);
    return once.hideLearned(text);
  }

  /**
   * Why an OData query could give a listed property's value under another name, or undefined: a $apply or $compute
   * (also one inside $expand) that names a listed property, as `aggregate(Salary with max as Pay)` does.
   */
  odataRenames(query: [string, string][]): string | undefined {
    if (!this.on) return undefined;
    for (const [k, v] of query) {
      if (!/^\$(?:apply|compute)$/i.test(k) && !/\$(?:apply|compute)\b/i.test(v)) continue;
      const name = odataTokens(v).find((t) => t.kind === "name" && this.listedColumn(t.text, t.text));
      if (name) return `${k} names ${name.text}, which SAP_MASK_FIELDS lists: SAP could give its value under another name. Leave it out of $apply and $compute`;
    }
    return undefined;
  }

  /**
   * Wraps a driver so that each view it reads teaches the masker (listed values, ids by label) and each action it
   * takes too (a value typed into a listed field). What `look` returns is not changed: the guard and the server read
   * the view as SAP gives it. The action goes to SAP as it is, but one that holds the placeholder never does.
   */
  watch(d: Driver): Driver {
    const w = d as Driver & { [WATCHED]?: true };
    if (w[WATCHED]) return d;
    w[WATCHED] = true;
    const act = d.act.bind(d);
    d.act = async (action) => {
      refusePlaceholder(action);
      this.action(action);
      return act(action);
    };
    if (!this.on) return d;
    const look = d.look.bind(d);
    d.look = async (options) => {
      const v = await look(options);
      this.learnView(v);
      // An editor's label is on the line before it, which a look at the editor alone leaves out: the whole view has it.
      if (options.id && v.split("\n").some((l) => this.editorHead(l, "")?.listed === false)) this.learnView(await look({ compact: false, keep: true }));
      return v;
    };
    return d;
  }

  // ---- the line rules ----

  /** Each line in parts, with a listed value replaced; the values replaced are learned. */
  private lines(text: string): Part[][] {
    let table: Table | undefined;
    // Fiori: the label a line before gave ("Label #x "Net Value"", then "Text #y "250.00"" with no label of its own).
    let label: { text: string; indent: number } | undefined;
    // Fiori: the tokens after a listed field are its values; their own lines have no label ("Token #__token1 "=1000"").
    let tokens = false;
    // A text editor whose lines follow, numbered; the label a line before gave, which names the editor.
    let editor: { listed: boolean } | undefined;
    let caption = "";
    // A listed field's value that goes on in the next line (a text area as Web Dynpro's view wrote it once).
    let goesOn = false;
    return text.split("\n").map((line) => {
      // Only under an editor's head: a tree's node or a line of code may read the same.
      const numbered = editor && EDITOR_LINE.exec(line);
      if (numbered) {
        const [, lead = "", body = ""] = numbered;
        if (editor?.listed) this.learnText(body, true);
        return [raw(lead), val(editor?.listed ? MASKED : this.typedCalls(body))];
      }
      if (goesOn && !this.startsLine(line)) {
        const end = line.indexOf('"');
        this.learnText(end < 0 ? line : line.slice(0, end), true);
        goesOn = end < 0;
        return [val(`${MASKED}${end < 0 ? "" : line.slice(end)}`)];
      }
      goesOn = false;
      if (indentOf(line) === 0) editor = undefined;
      const above = caption;
      caption = labelText(line);
      const ed = this.editorHead(line, above);
      if (ed) {
        editor = ed;
        table = undefined;
        return ed.parts;
      }
      const head = this.tableHead(line, table);
      if (head) {
        table = head.table;
        editor = undefined;
        return head.parts;
      }
      const row = this.row(line, table);
      if (row) return row;
      // A line less indented than the table's head ends its rows. In a Fiori table toolbars and cells stand between, at any deeper or, deep in a page, the same indent.
      if (table && (table.fiori ? indentOf(line) < table.indent : indentOf(line) <= table.indent)) table = undefined;
      const f = FIORI_LINE.exec(line);
      const before = f && label && label.indent === indentOf(line) ? label.text : undefined;
      if (f) label = FIORI_LABEL.test(f[1] ?? "") ? { text: /^ "([^"]*)"/.exec(f[3] ?? "")?.[1] ?? "", indent: indentOf(line) } : undefined;
      const token = !!f && FIORI_TOKEN.test(f[1] ?? "");
      if (f && !token) tokens = this.fioriListed(f, before);
      const parts = f && token && tokens ? this.fioriLine(f, before, true) : this.field(line, before);
      goesOn = OPEN_FIELD.test(line) && line.indexOf('"') === line.lastIndexOf('"') && parts.some((p) => p.t.startsWith(MASKED));
      return parts;
    });
  }

  /** Does this line start a control or a window of its own? */
  private startsLine(line: string): boolean {
    const type = GUI_LINE.exec(line)?.[3] ?? "";
    return CAPTION.has(type) || NO_VALUE.has(type) || VALUE.has(type) || EDITOR_HEAD.test(line) || DIAG_EDITOR.test(line) || /^(?:[+~=-] )?(?:(?:WINDOW|SECTION|NOTE) |TRANSACTION \S*  PROGRAM )/.test(line);
  }

  /**
   * A text editor's line: `<id>  text-editor  "text"  (read-only)`, DIAG's `r8  text-editor NAME (shell 105)  "text"`,
   * or `<id>  text-editor  300 lines` (`abap-editor  40 lines, cursor 3:1; ...`), whose lines follow. `label`: the
   * label on the line before.
   */
  private editorHead(line: string, label: string): { listed: boolean; parts: Part[] } | undefined {
    const m = EDITOR_HEAD.exec(line);
    const d = m ? null : DIAG_EDITOR.exec(line);
    if (!m && !d) return undefined;
    const [, lead = "", id = ""] = (m ?? d) as RegExpExecArray;
    const body = line.slice(lead.length);
    const ids = m ? [id] : [...(id ? [`cntl${id}/shell`] : []), /\((shell \d+)\)/.exec(lead)?.[1] ?? ""];
    const byLabel = this.listedLabel(label);
    const listed = byLabel || ids.some((x) => this.listedId(x));
    if (byLabel) for (const x of ids) if (x) this.remember(x);
    // How many lines there are is no value: the lines under it show it, and a read of more of them needs it.
    if (!listed || !body.startsWith('"')) return { listed, parts: [raw(lead), val(body)] };
    const end = body.lastIndexOf('"');
    const text = body.slice(1, end > 0 ? end : undefined);
    this.learnText(text, true);
    this.learnText(text.replace(/\\(["n])/g, (_, c: string) => (c === "n" ? "\n" : c)), true);
    return { listed, parts: [raw(lead), val(`"${MASKED}"${end > 0 ? body.slice(end + 1) : ""}`)] };
  }

  /** A field's line (SAP GUI, Web GUI, DIAG, Web Dynpro; Fiori), with its value hidden when the field is listed. */
  private field(line: string, before?: string): Part[] {
    // DIAG's full view: "r3  Purch. Org.  MEPO1222-EKORG@21="1000"  MEPO1222-EKOTX@27=[text]", a label before its fields.
    if (DIAG_ROW.test(line)) return this.diagRow(line);
    if (/^\s*(?:SECTION |tbar\b|keys: |toolbar: |menu: )/.test(line)) return [cap(line)];
    if (/^(?:[+~=-] )?FILTERS /.test(line)) return this.filters(line);
    // SAP GUI family: "<id>  <type>  <label> = "<value>"  (state)" or "<id>  label  <label>: <text>".
    const g = GUI_LINE.exec(line);
    if (g) return this.guiLine(g);
    // Fiori: "<Type> #<id> "<label>": "<value>" ..." (compact) or "<Type> id=<id> "<label>": value="..." (full).
    const f = FIORI_LINE.exec(line);
    if (f) return this.fioriLine(f, before);
    // The SDK line of an action and an action as JSON, in an error or a note: a short value too.
    return [val(this.typedCalls(line))];
  }

  /** The SDK line of an action (`.set("id", "v")`) and an action as JSON, with the value typed into a listed field hidden. */
  private typedCalls(line: string): string {
    return line
      .replace(/(\.(?:set|combo)\()("(?:[^"\\]|\\.)*")(, )("(?:[^"\\]|\\.)*"|-?\d[\d.]*)/g, (all, call: string, id: string, sep: string, v: string, at: number) => (this.typed(id, v, upTo(line.slice(at + all.length), /\)/)) ? `${call}${id}${sep}"${MASKED}"` : all))
      .replace(FILL_IN, (all, lead: string, label: string | undefined, id: string, sep: string) => (this.listed(id, label) ? `${lead}${sep}"${MASKED}"` : all))
      .replace(/("id":)("(?:[^"\\]|\\.)*")([^{}]*?"(?:value|key)":)("(?:[^"\\]|\\.)*"|-?\d[\d.]*)/g, (all, k: string, id: string, sep: string, v: string, at: number) => (this.typed(id, v, sep + upTo(line.slice(at + all.length), /\}/)) ? `${k}${id}${sep}"${MASKED}"` : all));
  }

  /** A value (as a JSON literal) typed into this id: is it hidden? It is learned then. `more`: the call's other arguments, which may name a column. */
  private typed(id: string, value: string, more: string): boolean {
    const v = unJson(value);
    const col = /"?\bcol"?: ?("(?:[^"\\]|\\.)*"|\d+)/.exec(more)?.[1];
    if (!v || !(this.listedId(unJson(id)) || this.listedCell(unJson(id), col && unJson(col))) || isVariable(v)) return false;
    this.learnText(v);
    return true;
  }

  private guiLine(g: RegExpExecArray): Part[] {
    const [, prefix = "", id = "", type = "", rest = ""] = g;
    const lead = `${prefix}${id}  ${type}  `;
    const place = CAPTION.has(type) || NO_VALUE.has(type) || VALUE.has(type) ? raw(lead) : cap(lead);
    // A cell names its column's id, which the table's head line does not have.
    this.columnId(id);
    if (CAPTION.has(type)) return [place, cap(rest)];
    if (NO_VALUE.has(type)) return [place, val(rest)];
    if (type === "field" || type === "dropdown") {
      const eq = rest.startsWith('= "') ? 0 : rest.indexOf(' = "');
      if (eq < 0) return this.listedId(id) ? [place, val(MASKED)] : [place, val(rest)];
      const label = rest.slice(0, eq);
      // Without a label: `= "`, or ` = "` after the two spaces.
      const at = eq + (rest.startsWith('= "') ? 3 : 4);
      const value = rest.slice(at);
      const byLabel = this.listedLabel(label) || this.cellColumn(id);
      if (!byLabel && !this.listedId(id)) return [place, cap(rest.slice(0, at)), val(value)];
      if (byLabel) this.remember(id);
      const head = [place, cap(rest.slice(0, at))];
      if (type === "field") {
        const end = value.lastIndexOf('"');
        const v = end >= 0 ? value.slice(0, end) : value;
        this.learn(v);
        this.learn(v.replace(/\\(.)/g, "$1"));
        return [...head, val(`${MASKED}"${end >= 0 ? value.slice(end + 1) : ""}`)];
      }
      // A dropdown: its key and its text go, and its entries (the other values it could hold) are left out.
      const dd = /^([^"]*)"(?: (\S.*?))?(?:\s{2}|$)/.exec(value);
      this.learn(dd?.[1]);
      this.learn(dd?.[2]);
      return [...head, val(`${MASKED}"${/\s{2}\((?:edit|read-only)[^)]*\)/.exec(value)?.[0] ?? ""}`)];
    }
    const colon = type === "label" || type === "text" || type === "textview" || type === "value" ? rest.indexOf(": ") : -1;
    const label = colon > 0 ? rest.slice(0, colon) : "";
    const byLabel = this.listedLabel(label) || this.cellColumn(id);
    // A label drawn in a cell ("lbl[6,5]", a classic list's or a hit list's line) is a value; a field's own label names it.
    if (!byLabel && !this.listedId(id)) return [place, type === "label" && colon < 0 && !CELL_END.test(id) ? cap(rest) : val(rest)];
    const v = colon > 0 ? rest.slice(colon + 2) : rest;
    // "lblVBAK-NETWR  label  Net value": the field's name, not its value (a text drawn in a table's cell is one).
    if (/^icon "/.test(v) || (type === "label" && colon < 0 && !byLabel && isCaption(id) && !this.hit(lastOf(id)))) return [place, cap(rest)];
    if (byLabel) this.remember(id);
    this.learn(between(v, '"', '"'));
    return [place, cap(colon > 0 ? `${label}: ` : ""), val(MASKED)];
  }

  /** The name a Fiori line gives its field: its label, the label before it, or the placeholder of a filter bar's field. */
  private fioriLabel(after: string, before: string | undefined): string | undefined {
    return /^ "([^"]*)":/.exec(after)?.[1] ?? before ?? / placeholder="([^"]*)"/.exec(after)?.[1];
  }

  /** Is the field of this Fiori line listed (by its name or its id)? */
  private fioriListed(f: RegExpExecArray, before: string | undefined): boolean {
    return !FIORI_CAPTION.test(f[1] ?? "") && this.listed(f[2], this.fioriLabel(f[3] ?? "", before));
  }

  /** `value`: the line holds a value of the listed field before it. */
  private fioriLine(f: RegExpExecArray, before: string | undefined, value = false): Part[] {
    const [, prefix = "", id = "", after = ""] = f;
    const lab = /^ "([^"]*)":/.exec(after);
    const captionId = /(?:::|-)label$/i.test(id);
    if (FIORI_CAPTION.test(prefix) || captionId) return [cap(prefix + id + after)];
    const chart = after.indexOf(" data: ");
    if (chart >= 0) {
      const names = after.slice(chart).split(/[^\w=]/).filter((p) => p.includes("=")).map((p) => p.slice(0, p.indexOf("=")));
      const listed = names.some((n) => this.listedColumn(n, n));
      // For a screenshot, which draws the values as the chart's labels. Its labels alone do not say what they show.
      if (names.length) this.charts.set(id.toLowerCase(), listed);
      else this.charts.delete(id.toLowerCase());
      return listed ? [cap(prefix + id), val(`${after.slice(0, chart)} data: ${MASKED}`)] : [cap(prefix + id), val(after)];
    }
    const byLabel = this.listedLabel(this.fioriLabel(after, before));
    const from = lab ? lab[0].length : 0;
    const lead = cap(prefix + id + after.slice(0, from));
    const body = after.slice(from);
    if (!value && !byLabel && !this.listedId(id)) return [lead, val(body)];
    if (byLabel) this.remember(id);
    // `"value"` and `name="text"`, one after the other: a placeholder names the field and stays; only what is the field's value is learned.
    const out: Part[] = [lead];
    let rest = body;
    for (let m = FIORI_PART.exec(rest); m; m = FIORI_PART.exec(rest)) {
      const start = m[0].length;
      const close = rest.slice(start).search(/"(?=$| \(| \{| \[| [A-Za-z]+=)/);
      const end = close < 0 ? rest.lastIndexOf('"') : start + close;
      if (end < start) break;
      const name = m[1] ?? "";
      const text = rest.slice(start, end);
      if (name === "placeholder") out.push(cap(rest.slice(0, end + 1)));
      else {
        if (!name || FIORI_VALUE.has(name)) for (const v of text.split('" "')) this.learnToken(v);
        out.push(val(`${m[0]}${text && MASKED}"`));
      }
      rest = rest.slice(end + 1);
    }
    // "(and 2 tokens not shown: "a", "b")": values too. Another quote (a message about the value) is hidden, not learned.
    const more = /\(and \d+ tokens? not shown: /.exec(rest);
    if (more) for (const m of rest.slice(more.index).matchAll(/"([^"]*)"/g)) this.learnToken(m[1] ?? "");
    const first = rest.indexOf('"');
    const last = rest.lastIndexOf('"');
    out.push(val(first < 0 ? rest : last > first ? `${rest.slice(0, first)}"${MASKED}"${rest.slice(last + 1)}` : `${rest.slice(0, first)}${MASKED}`));
    return out;
  }

  /** `FILTERS Supplier "=1000", "=2000"; Plant "1010"  (set in ...)`: the values a Fiori filter bar holds, by the fields' names. */
  private filters(line: string): Part[] {
    const at = line.indexOf("FILTERS ") + 8;
    const out: Part[] = [cap(line.slice(0, at))];
    let rest = line.slice(at);
    for (let open = rest.indexOf(' "'); open > 0; open = rest.indexOf(' "')) {
      const name = rest.slice(0, open);
      const listed = this.listed(name, name);
      const from = open + 2;
      // The quote that ends the field: the next field or the note follows.
      let end = rest.indexOf('"', from);
      const last = (i: number) => i + 1 === rest.length || rest.startsWith("  (", i + 1) || (rest.startsWith("; ", i + 1) && /^[^"]+ "/.test(rest.slice(i + 3)));
      while (end >= 0 && !last(end)) end = rest.indexOf('"', end + 1);
      if (end < 0) return [...out, listed ? val(`${name} ${MASKED}`) : val(rest)];
      const values = rest.slice(from, end);
      if (listed) for (const v of values.split('", "')) this.learnToken(v);
      out.push(cap(`${name} "`), val(`${listed ? MASKED : values}"`));
      rest = rest.slice(end + 1);
      if (!rest.startsWith("; ")) break;
      out.push(cap("; "));
      rest = rest.slice(2);
    }
    return [...out, val(rest)];
  }

  /** The table last seen under this id, written whole or as a handle (its end). */
  private tableOf(owner: string): Table | undefined {
    if (!owner) return undefined;
    const o = owner.toLowerCase();
    const known = this.tables.get(o);
    if (known) return known;
    for (const [k, t] of this.tables) if (k.endsWith(`/${o}`) || o.endsWith(`/${k}`)) return t;
    return undefined;
  }

  /** Keeps a table under its id, with the column ids an earlier view of it named. */
  private keep(owner: string, t: Table): Table {
    if (!owner) return t;
    const was = this.tableOf(owner);
    if (was) t.cols.forEach((c, i) => !c.id && was.cols[i]?.id && was.cols[i]?.title === c.title && (c.id = was.cols[i]?.id as string));
    const o = owner.toLowerCase();
    this.tables.delete(o);
    this.tables.set(o, t);
    if (this.tables.size > TABLES_MAX) this.tables.delete(this.tables.keys().next().value as string);
    return t;
  }

  /** "<table id>/txtX-Y[2,0]": the id of the table's column 2. */
  private columnId(id: string): void {
    const cell = CELL_ID.exec(id);
    const col = cell && this.tableOf(cell[1] ?? "")?.cols[Number(cell[3])];
    if (col && !col.id) col.id = cell[2] as string;
  }

  /** A table control's cell in a full view ("<table id>/txtX-Y[2,0]"): is its column, by the table's head line, listed? */
  private cellColumn(id: string): boolean {
    const cell = CELL_ID.exec(id);
    const col = cell && this.tableOf(cell[1] ?? "")?.cols[Number(cell[3])];
    return !!col && this.listedColumn(col.title, col.id);
  }

  /** A line of DIAG's full view with each listed field's value hidden: by its id, or by the label text before it. */
  private diagRow(line: string): Part[] {
    const parts = line.split("  ");
    let label = "";
    const out: Part[] = [];
    parts.forEach((p, i) => {
      if (i) out.push(cap("  "));
      const m = i ? diagField(p) : undefined;
      if (!m) {
        // Free text is the label of the fields after it, up to the next text ("/" between two fields is none).
        if (i && /\p{L}/u.test(p) && !/^(?:<|tabs |table |list |tree |grid )/.test(p)) label = p.trim();
        // A classic list's line is values; so is a text no field follows.
        out.push(val(p));
        return;
      }
      const { id, value } = m;
      const byLabel = this.listedLabel(label);
      // SAP writes some labels in a read-only text field: "RV45A-TXT_VBELN@0="Standard Order"  VBAK-VBELN@21=...".
      if (/TXT/.test(id) && m.shown && /\p{L}/u.test(value)) label = value;
      if (!byLabel && !this.listedId(id)) return void out.push(val(p));
      if (byLabel) this.remember(id);
      this.learn(value);
      out.push(cap(m.lead), val(m.shown ? `"${MASKED}"` : MASKED), val(m.tail));
    });
    return out;
  }

  /** A table's, grid's or tree's head line: its columns, which a row's cells follow. */
  private tableHead(line: string, open: Table | undefined): { table: Table; parts: Part[] } | undefined {
    // A compact table control's legend: "  columns: 0 Item=txtVBAP-POSNR (read-only), 1 Material=..."
    if (/^(?:[+~=-] )?\s*columns: /.test(line)) {
      const owner = open?.owner ?? "";
      const cols: Column[] = [];
      for (const c of legendColumns(line)) cols[c.index] = { title: c.title, ...(c.id ? { id: c.id } : {}) };
      // "as listed before": the columns the table had.
      const known = cols.length ? undefined : this.tableOf(owner);
      const table: Table = { kind: "titled", owner, cols: known?.cols ?? cols, indent: Math.max(0, indentOf(line) - 1) };
      return { table: known ? table : this.keep(owner, table), parts: [cap(line)] };
    }
    const kindOf = TABLE_LINE.exec(line);
    const fiori = kindOf ? null : FIORI_LINE.exec(line);
    if (!kindOf && !(fiori && line.includes(" columns: "))) return undefined;
    const kind = kindOf?.[2] ?? kindOf?.[3] ?? "table";
    if (kind === "list") return undefined;
    const owner = kindOf ? (kindOf[1] ?? kindOf[4] ?? "") : (fiori?.[2] ?? "");
    // "; columns: ", never the "selected columns: " a grid's line says before it (Web GUI, SAP GUI: SAP-248), also in a
    // diff's "selected columns: X; columns as before": taken for the columns, its ids put every cell under another
    // column, and a masked column's cells went unmasked. DIAG and Fiori write " columns: " with no "; " before it.
    const own = line.indexOf("; columns: ");
    const at = own < 0 ? line.search(/(?<!\bselected) columns: /) : own + 1;
    const indent = indentOf(line);
    const known = () => this.tableOf(owner);
    if (at < 0 || /^as (?:listed )?before\b/.test(line.slice(at + 10))) {
      // No columns, or "columns as before": the ones it had. A compact table control's legend may follow.
      const was = known();
      return { table: { kind: was?.kind ?? "titled", owner, cols: was?.cols ?? [], indent }, parts: [val(line)] };
    }
    const spec = line.slice(at + 10);
    // DIAG's table control writes each cell with its column: "3 rows (2 with data on show), 109 columns: Item VBAP-POSNR | ...".
    const titled = kind === "table" && /, \d+$/.test(line.slice(0, at));
    const cols: Column[] = [];
    for (const part of columnParts(spec, !!fiori)) {
      const p = part.trim();
      // A grid's "NETWR=Net value"; DIAG's "Net value VBAP-NETWR"; else the title alone.
      const eq = kind === "grid" ? /^([A-Za-z0-9_/%~.-]+)=(.*)$/.exec(p) : null;
      const ddic = eq ? null : /^(?:(.*\S) )?([A-Z0-9_/]+-[A-Z0-9_/]+)$/.exec(p);
      cols.push(eq ? { id: eq[1] as string, title: (eq[2] ?? "").trim() } : ddic ? { title: ddic[1] ?? "", id: ddic[2] as string } : { title: p });
    }
    const table = this.keep(owner, { kind: kind === "tree" ? "tree" : titled ? "titled" : "pipe", owner, cols, indent, ...(fiori ? { fiori: true } : {}) });
    return { table, parts: [val(line.slice(0, at)), cap(line.slice(at))] };
  }

  /** A row of a table, grid or tree with its listed cells hidden; undefined when the line is no row. */
  private row(line: string, open: Table | undefined): Part[] | undefined {
    const m = ROW.exec(line);
    if (!m) return open?.kind === "tree" && indentOf(line) > open.indent ? this.node(line, open) : undefined;
    const [, head = "", body = ""] = m;
    // Fiori: the row's id says its table when the head is not here.
    const rowId = /#(\S+)/.exec(head)?.[1];
    const table = open ?? (rowId ? this.rowTables.get(rowId) : undefined);
    if (rowId && open) {
      this.rowTables.delete(rowId);
      this.rowTables.set(rowId, open);
      if (this.rowTables.size > LEARN_MAX) this.rowTables.delete(this.rowTables.keys().next().value as string);
    }
    const lead = cap(`${head}: `);
    if (body === "(empty)") return [lead, val(body)];
    // A table control known from its full view only: its cells name their columns all the same.
    const first = TITLED.exec(body)?.[1];
    const named = first !== undefined && !table?.fiori && table?.kind === "pipe" && table.cols.some((c) => c?.title === bareTitle(first));
    if (table ? table.kind === "titled" || named : first !== undefined) return [lead, ...this.titledCells(body, table)];
    if (!table) return undefined;
    // What is no cell: a tree's or a Fiori row's marks, its state, its context and the hint after it. A space with no
    // mark after it is an empty first cell's (" | 59 | ..."): taken as a mark, the cells were one short of the columns
    // and every cell of the row was hidden (a grid's total row, 0.9.1 check F7).
    const marks = /^(?:\s*\[[-+x ]\] )*/.exec(body)?.[0] ?? "";
    const tail = / \{ctx:| {2}\((?:press |selected\))/.exec(body.slice(marks.length));
    const end = tail ? marks.length + tail.index : body.length;
    return [lead, val(marks), ...this.pipeCells(body.slice(marks.length, end), table), val(body.slice(end))];
  }

  /** "A | B | C" under the columns of a head line. */
  private pipeCells(body: string, table: Table): Part[] {
    const listed = table.cols.map((c) => this.listedColumn(c?.title, c?.id));
    if (!listed.some(Boolean)) return [val(body)];
    const cells = body.split(" | ");
    // A cell that holds " | " itself: which part is the listed column is not known, so the whole row goes. A tree leaves out the empty ones at its end.
    const unknown = table.kind === "tree" ? cells.length > listed.length : cells.length !== listed.length;
    return [
      val(
        cells
          .map((cell, i) => {
            if (!unknown && !listed[i]) return cell;
            if (!unknown) this.learn(cell);
            return cell.trim() ? MASKED : cell;
          })
          .join(" | "),
      ),
    ];
  }

  /** A node of a tree with columns: "[-] Plant 1000 | 312,000  {node 5}", or DIAG's "Full | Reserved=100  {5}". */
  private node(line: string, table: Table): Part[] | undefined {
    const lead = /^(?:[+~=-] )?\s*(?:\[[-+]\] )?/.exec(line)?.[0] ?? "";
    let end = line.endsWith("}") ? line.lastIndexOf("  {") : -1;
    if (end < lead.length) return undefined;
    // What follows the texts: the node's items, and its states.
    const items = line[end - 1] === "]" ? line.lastIndexOf(" [items ", end) : -1;
    if (items >= lead.length) end = items;
    for (let state = NODE_STATES.find((x) => line.endsWith(x, end)); state; state = NODE_STATES.find((x) => line.endsWith(x, end))) end -= state.length;
    const body = line.slice(lead.length, end);
    const tail = line.slice(end);
    const titles = new Set(table.cols.map((c) => c.title).filter(Boolean));
    const named = body.split(" | ").slice(1).some((c) => titles.has(c.slice(0, c.indexOf("="))));
    // A node's key stays, to act on the node, unless it is the hidden value itself.
    const open = tail.lastIndexOf("{") + (tail.startsWith("node ", tail.lastIndexOf("{") + 1) ? 6 : 1);
    const key = tail.slice(open, -1).trim();
    const keyTail = (hidden: string[]) => val(key && hidden.some((h) => h.trim() === key) ? `${tail.slice(0, open)}${MASKED}}` : tail);
    if (!named) return [val(lead), ...this.pipeCells(body, table), keyTail(body.split(" | ").filter((_, i) => this.listedColumn(table.cols[i]?.title, table.cols[i]?.id)))];
    const hidden: string[] = [];
    const cells = body.split(" | ").map((c) => {
      const title = c.slice(0, Math.max(0, c.indexOf("=")));
      if (!titles.has(title) || !this.listedLabel(title)) return c;
      hidden.push(c.slice(title.length + 1));
      this.learn(c.slice(title.length + 1));
      return `${title}=${MASKED}`;
    });
    return [val(lead + cells.join(" | ")), keyTail(hidden)];
  }

  /**
   * Cells that carry their column: "Item=10; Description [col 4]=Pump; Rej [ ]" (a table control, by its legend),
   * "Item=10; Text(VBAP-ARKTX)=Pump" (DIAG). A part that names no column belongs to the value before it ("a; b").
   */
  private titledCells(body: string, table: Table | undefined): Part[] {
    const titles = new Set((table?.cols ?? []).map((c) => c?.title).filter(Boolean));
    const cells: { title: string; sep: string; value: string }[] = [];
    for (const piece of body.split("; ")) {
      const c = TITLED.exec(piece);
      const title = c?.[1] ?? "";
      const known = !table || !titles.size || titles.has(title) || titles.has(bareTitle(title)) || this.titleListed(title, table);
      const last = cells.at(-1);
      if (c && known) cells.push({ title, sep: c[2] as string, value: piece.slice(c[0].length) });
      else if (last) last.value += `; ${piece}`;
      else cells.push({ title: "", sep: "", value: piece });
    }
    return cells.flatMap((c, i) => {
      const lead = `${i ? "; " : ""}${c.title}${c.sep}`;
      // A box ("Rej [x]") has no value but its state.
      if (c.sep !== "=" || !c.value || !this.titleListed(c.title, table)) return [cap(lead), val(c.value)];
      this.learn(between(c.value, "[", "]"));
      return [cap(lead), val(MASKED)];
    });
  }

  /** Is the column a cell names listed? "Description [col 4]" is column 4, "Text(VBAP-ARKTX)" has its id; a title of several columns counts when one is. */
  private titleListed(title: string, table: Table | undefined): boolean {
    const bare = bareTitle(title);
    if (this.listedLabel(title) || this.listedLabel(bare)) return true;
    const id = /\(([^()]+)\)$/.exec(title)?.[1];
    if (id && (this.listedColumn(undefined, id) || table?.cols.some((c) => c?.id === id))) return this.listedColumn(undefined, id);
    const n = / \[col (\d+)\]$/.exec(title)?.[1];
    const named = (t: Table) => (n !== undefined && t.cols[Number(n)] ? [t.cols[Number(n)] as Column] : t.cols.filter((c) => c && (c.title === title || c.title === bare)));
    // No table known (rows of a search, without their legend): any table seen with that column.
    return (table?.cols.length ? [table] : [...this.tables.values()]).some((t) => named(t).some((c) => (c.title === bare || c.title === title) && this.listedColumn(c.title, c.id)));
  }
}

interface Column {
  title: string;
  id?: string;
}
interface Table {
  /** titled: each cell names its column; pipe: cells in the columns' order; tree: nodes. */
  kind: "titled" | "pipe" | "tree";
  owner: string;
  cols: Column[];
  /** The head line's indent: a line indented no more ends the table. */
  indent: number;
  fiori?: boolean;
}

/** A plain object, as JSON makes them. */
const plain = (v: object): boolean => {
  const p = Object.getPrototypeOf(v);
  return p === Object.prototype || p === null;
};

/** A line's indent, after a diff answer's mark. */
const indentOf = (line: string): number => /^(?:[+~=-] )?(\s*)/.exec(line)?.[1]?.length ?? 0;

const WORD = /[\p{L}\p{N}]/u;
/** The character that ends before `i`, and the one that starts at `i` (a pair of surrogates is one). */
const charBefore = (s: string, i: number): string => (/[\udc00-\udfff]/.test(s[i - 1] ?? "") ? s.slice(Math.max(0, i - 2), i) : (s[i - 1] ?? ""));
const charAt = (s: string, i: number): string => String.fromCodePoint(s.codePointAt(i) ?? 32);

/** `${name}`: a variable of a recording. */
export const isVariable = (v: string): boolean => /^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/.test(v);
const unJson = (s: string): string => {
  try {
    return String(JSON.parse(s));
  } catch {
    return s;
  }
};

const decoded = (s: string): string => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

/** The text on one line, each run of blanks as one. */
const oneBlank = (s: string): string => s.split(/\s+/).filter(Boolean).join(" ");

/** The text of a line that is a label and nothing else (DIAG's full view: "r4  Internal note"); "" for any other line. */
function labelText(line: string): string {
  const g = GUI_LINE.exec(line);
  if (g?.[3] === "label") return CELL_END.test(g[2] ?? "") ? "" : (g[4] ?? "").trim();
  const row = DIAG_ROW.exec(line);
  const text = row ? line.slice(row[0].length).trim() : "";
  return text.includes("  ") || /@\d+=/.test(text) ? "" : text;
}

const lastOf = (id: string): string => id.slice(id.lastIndexOf("/") + 1);
/** An id of a cell: "lbl[6,5]", "txtX-Y[2,0]". */
const CELL_END = /\[\d+,\d+\]$/;
/** A label element of SAP GUI ("lblVBAK-NETWR"), not one drawn in a table's cell ("lblX[2,0]"). */
const isCaption = (id: string): boolean => /^lbl/.test(lastOf(id)) && !CELL_END.test(id);
/** A control whose label is the text it shows: a link, a text (SAP GUI's line types, UI5's control types). */
const VALUE_TYPE = /^(?:link|text|textview|value)$/i;
/** A column title without what tells it from its twin: "Description [col 4]", "Description(VBAP-ARKTX)". */
const bareTitle = (t: string): string => t.replace(/ \[col \d+\]$|\([A-Z0-9_/-]+\)$/, "");

/** The text before the first place the pattern matches; all of it when it does not. */
const upTo = (s: string, p: RegExp): string => {
  const at = s.search(p);
  return at < 0 ? s : s.slice(0, at);
};

/** The column names of a head line's "columns: ..." part, without the notes after them. */
function columnParts(spec: string, fiori: boolean): string[] {
  let s = spec;
  if (fiori) {
    // "A | B; under each row: C | D (3 rows; sorted by A)": a row's cells are A, B, C, D. "(hidden for width: E)" names
    // columns drawn on no row's line, and comes with no row count when the binding has no length (review of #325).
    s = upTo(s, / \((?:\d[\d,.]* (?:rows|drawn|loaded)|loading|rows not loaded|STALE|off screen|hidden for width: )/);
    const at = s.indexOf("; under each row: ");
    if (at >= 0) return [...(at ? s.slice(0, at).split(" | ") : []), ...s.slice(at + "; under each row: ".length).split(" | ")];
    return s.split(" | ");
  }
  s = upTo(upTo(s, /; (?:empty(?: in (?:these rows|the rows on show))?: |\d+ (?:more columns|columns empty)|which nodes )/), / {2}\(\d+ of \d+ columns/);
  return s.split(" | ").filter((c) => !c.startsWith("right of the edge") && !/^\(\d+ more/.test(c));
}

/** Tables and grids kept at most. */
const TABLES_MAX = 200;

/** "<diff mark?><indent><id>  <type>  <rest>": the SAP GUI, Web GUI, DIAG and Web Dynpro line. */
const GUI_LINE = /^((?:[+~=-] )?\s*)(\S+)  ([a-z][a-z-]*)  ([^]*)$/;
/** "<id>  text-editor  ..." and "<id>  abap-editor  ..." (DIAG's id may be "shell 8"), up to the text; DIAG's full "r8  text-editor NAME (shell 105) (read-only)  ...". */
const EDITOR_HEAD = /^((?:[+~=-] )?\s*(shell \d+|\S+)  (?:text|abap)-editor  )/;
const DIAG_EDITOR = /^((?:[+~=-] )?\s*(?:r\d+  )?text-editor (?:([^\s(]+) )?\(shell \d+\)(?: \(read-only\))?  )(?=")/;
/** A line of a text editor under its head: "  line 12: ...", also in a diff. */
const EDITOR_LINE = /^((?:[+~=-] )?\s{2,}line \d+: )([^]*)$/;
/** A field's line, whose value may go on in the next line. */
const OPEN_FIELD = /^(?:[+~=-] )?\s*\S+  field  /;
/** The guard's words for a value typed: `fill in "Note" (cntlNOTE/shell) with "..."`, its value cut short. */
const FILL_IN = /(\bfill in (?:"([^"]{1,80})"(?: \(|(?= with )))?([^\s")]*)\)?)( with )"(?:[^"\\]|\\.)*"/g;
/** "<id>  grid  ..." (also table, tree) or DIAG's full "r3  grid <name>  ...". */
const TABLE_LINE = /^(?:[+~=-] )?(?:(\S+) {2}(table|grid|tree) {2}|(?:r\d+ {2})?(table|grid|tree) (\S+))/;
/** A row: "  row 3 (selected): ", DIAG's "  row 0 r8: ", Fiori's "Row #id row 3: " and "  row 3 #id (open): ". */
const ROW = /^((?:[+~=-] )?\s*(?:row \d+(?: r\d+)?(?: \([^()]*\))*(?: #\S+)?(?: \([^()]*\))?|total #\S+|[A-Za-z][\w.]* (?:#|id=)\S+(?: .*?)? row(?: \d+)?)): ([^]*)$/;
/** A cell that names its column: "Item=", "Rej [x]". */
const TITLED = /^([^=;|]+?)(=| \[[xX ]\](?=$|;| \())/;
const CELL_ID = /^(.*)\/([^/]*)\[(\d+),\d+\]$/;
/** "<Type> #<id>..." or "<Type> id=<id>...": a Fiori line (POPUP first for a popup). */
const FIORI_LINE = /^((?:[+~=-] )?\s*(?:POPUP )?[A-Za-z][\w.]* (?:#|id=))(\S+)([^]*)$/;
/** Fiori controls that name things and hold no field's value (a table's Column has its title's tooltip; its cells are the rows'). */
const FIORI_CAPTION = /(?:Button|Label|IconTabFilter|Section|CheckBox|RadioButton|Switch|SmartTable|Column) (?:#|id=)$/;
const FIORI_LABEL = /Label (?:#|id=)$/;
/** A filter's token, on a line of its own after its field. */
const FIORI_TOKEN = /\bToken(?:izer)? (?:#|id=)$/;
/** A text of a Fiori line, up to its opening quote: `"` or `value="`. */
const FIORI_PART = /^ *(?:([A-Za-z]+)=)?"/;
/** The texts that are a field's value (a tooltip or a message is about it). */
const FIORI_VALUE = new Set(["text", "value", "title", "heading", "number", "objectTitle"]);
/** A parameter of an app's address, or a property of its object's key: "?A=1&B=2", "&/Orders(A='1',B=2)". */
const APP_PARAMETER = /([?&(,/])([A-Za-z_][\w.-]*)=('?)([^&,()'?#/]+)/g;
/** OData's comparison operators. */
const COMPARE = new Set(["eq", "ne", "gt", "ge", "lt", "le"]);
/** A part of an OData address or filter: a string or a number (a value), a name, blanks, or another character. */
interface OdataToken {
  kind: "string" | "number" | "name" | "blank" | "other";
  text: string;
}
/** A part of an address, decoded; as written when it does not decode. */
function decodedPart(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
const unquoted = (v: string) => (v.startsWith("'") ? v.slice(1, v.endsWith("'") && v.length > 1 ? -1 : undefined).replaceAll("''", "'") : v);
/**
 * An OData text in tokens, by one scan (no pattern a long text could make slow): a string ('it''s', to its end when
 * nothing closes it), a name (a property, an operator, a function: `datetime'...'` is a name and a string), a number
 * standing alone (not the digits of a name), blanks, and any other character.
 */
function odataTokens(text: string): OdataToken[] {
  const out: OdataToken[] = [];
  const word = (c: string | undefined) => !!c && /[A-Za-z0-9_]/.test(c);
  const digit = (c: string | undefined) => !!c && c >= "0" && c <= "9";
  let i = 0;
  while (i < text.length) {
    const c = text[i] as string;
    let j = i + 1;
    let kind: OdataToken["kind"] = "other";
    if (c === "'") {
      kind = "string";
      while (j < text.length && !(text[j] === "'" && text[j + 1] !== "'")) j += text[j] === "'" ? 2 : 1;
      j = Math.min(j + 1, text.length);
    } else if (/[A-Za-z_]/.test(c)) {
      kind = "name";
      while (word(text[j])) j++;
    } else if ((digit(c) || (c === "-" && digit(text[i + 1]))) && !word(text[i - 1]) && text[i - 1] !== ".") {
      kind = "number";
      while (digit(text[j]) || ((text[j] === "." || text[j] === "e" || text[j] === "E") && digit(text[j + 1]))) j++;
      if (/[mMdDfFlL]/.test(text[j] ?? "") && !word(text[j + 1])) j++;
      // Digits run into letters ("12ab"): a name's, not a value.
      if (word(text[j])) {
        kind = "name";
        while (word(text[j])) j++;
      }
    } else if (/\s/.test(c)) {
      kind = "blank";
      while (j < text.length && /\s/.test(text[j] as string)) j++;
    }
    out.push({ kind, text: text.slice(i, j) });
    i = j;
  }
  return out;
}
/**
 * What names a place in any text, not a value: an id of SAP GUI, a screen, a row, a node, and the numbers of a ready-made
 * call. A learned number is not hidden there.
 */
const PLACES =
  /wnd\[\d+\][^\s"',;|)=]*|\bsub[A-Za-z0-9_]*:[^\s"',;|)=]+|\b(?:ctxt|txt|cmb|chk|rad|lbl|pwd|cntl|tbl|btn|tabs|tabp)[A-Z0-9_/[][^\s"',;|)=]*|\bSCREEN \d+|\b(?:SAP|[YZ])[A-Z0-9_]*\/\d{4}\b|\brows? \d+(?:-\d+)?(?![\d.,]*\d)|\b\d+ (?:rows|nodes)\b|\(visible \d+(?:, first \d+)?\)|\{node [^{}"]*\}|\{\d+\}|"rows":"\d+-\d+"|"(?:row|to)":\d+/g;
/** A row of DIAG's full view ("r3  ..."), and one field on it: id@column= "value", [input] or dropdown [key]. */
const DIAG_ROW = /^(?:[+~=-] )?\s*r\d+(?: \([^()]*\))?  /;
const DIAG_FIELD = /^([^\s@]+)@\d+=(?:dropdown )?(?=["[])/;
/** A field of DIAG's full view in parts; `shown`: read-only (`"value"`), not input (`[value]`). */
function diagField(p: string): { id: string; lead: string; shown: boolean; value: string; tail: string } | undefined {
  const m = DIAG_FIELD.exec(p);
  if (!m) return undefined;
  const lead = m[0];
  const shown = p[lead.length] === '"';
  const end = p.lastIndexOf(shown ? '"' : "]");
  // Cut short: all of it is the value.
  const close = end > lead.length ? end : p.length;
  return { id: m[1] ?? "", lead, shown, value: p.slice(lead.length + 1, close), tail: p.slice(close + 1) };
}
/** What a tree's node line says after the node's texts. */
const NODE_STATES = [" (selected)", " (greyed out)", " (in a closed folder)"];
/** Lines whose text names something: a button, a tab, a menu. */
const CAPTION = new Set(["button", "tab", "tabs", "roadmap", "menubar", "menu", "toolbar", "keys", "group", "command-field", "checkbox", "radio"]);
/** Other lines that hold no value of a field. */
const NO_VALUE = new Set(["table", "grid", "tree", "list", "status", "mainwindow", "title", "html-viewer", "shell", "section"]);
/** Lines of a field or a text: what follows may be a value. */
const VALUE = new Set(["field", "dropdown", "label", "text", "textview", "value"]);
/** Records whose keys a person or a program named, not this server. */
const NAMED_BY_USER = new Set(["outputs", "inputs", "variables", "vars", "key"]);
/** Keys of this server's data whose number counts, places or times something: a row, a step, a duration, a port. */
const COUNTS =
  /^(?:n|i|x|y|ms|\w+Ms|rows?|cols?|columns?|lines?|steps?|lastSteps|index|ordinal|level|count|total|ran|passed|failed|skipped|flaky|prepared|verified|unverified|runs|retr(?:y|ies)|attempts?|timed|timeout|to|from|at|since|first|last|visible|width|height|ports?|pid|tabId|vkey|format|version|revision|workers?)$/;
/** Keys of JSON data that say a place or a kind, never a field's value. */
const PLACE = new Set(["do", "risk", "outcome", "transaction", "program", "screen", "number", "system", "client", "surface", "method", "at", "type", "format", "write", "via"]);
const PLACE_VALUE = /^[\w/.:*+-]{0,40}$/;
/** An id of SAP GUI, Web GUI or DIAG: technical, whatever numbers it holds. */
const GUI_ID = /^(?:wnd\[|[a-z]{3,8}[A-Z0-9_%*\\/[]|@\d|[A-Z0-9_/]+-[A-Z0-9_]+$)/;

/** The languages maskCode reads: TypeScript, VBScript, JSON, Gherkin. */
export type CodeLang = "ts" | "vbs" | "json" | "gherkin";
/**
 * A word of code: an identifier holds "_" ("calm_create_test_case"), so a one-word value without a digit is no word of
 * its own beside one. A value with a digit or a blank ("4711" in "order_4711") still is, as in any text.
 */
const CODE_WORD = /[\p{L}\p{N}_$]/u;
/** A number literal of code: 300, 61234.56, 1e3, 0x1F, 10n. */
const CODE_NUMBER = /0[xXoObB][\da-fA-F_]+n?|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?n?/y;
/** Before a regular expression literal (not a division): an operator, an opening bracket, a keyword. */
const BEFORE_REGEX = /^(?:[(,=:[!&|?{};+\-*%<>~^]|return|typeof|case|in|of|new|delete|void|throw|else|yield|await)?$/;

/**
 * Where a program's string literals, comments and regular expressions hold their text, as [start, end) spans; an
 * import's path is none. `numbers`: its number literals too.
 */
function codeTexts(src: string, lang: CodeLang, numbers: boolean): [number, number][] {
  const out: [number, number][] = [];
  const n = src.length;
  /** A number literal at `i` (not inside a name): where it ends, as a span if numbers count. */
  const number = (i: number): number => {
    CODE_NUMBER.lastIndex = i;
    const end = CODE_NUMBER.exec(src) ? CODE_NUMBER.lastIndex : i + 1;
    if (numbers) out.push([i, end]);
    return end;
  };
  /** The end of a quoted text from `i` (after its quote): its closing quote, or the line's end. */
  const quoted = (i: number, q: string, doubled: boolean, escapes: boolean): number => {
    let j = i;
    for (; j < n && src[j] !== "\n"; j++) {
      if (escapes && src[j] === "\\") j++;
      else if (src[j] === q) {
        if (!doubled || src[j + 1] !== q) return j;
        j++;
      }
    }
    return j;
  };
  const eol = (i: number) => (src.indexOf("\n", i) < 0 ? n : src.indexOf("\n", i));
  if (lang !== "ts") {
    for (let i = 0; i < n; i++) {
      const c = src[i];
      const comment = (lang === "vbs" && c === "'") || (lang === "gherkin" && c === "#" && /^\s*$/.test(src.slice(src.lastIndexOf("\n", i - 1) + 1, i)));
      if (comment) {
        out.push([i + 1, eol(i)]);
        i = eol(i);
      } else if (c === '"') {
        const end = quoted(i + 1, '"', lang === "vbs", lang === "json");
        out.push([i + 1, end]);
        i = end;
      } else if (/\d/.test(c as string) && !CODE_WORD.test(src[i - 1] ?? "")) i = number(i) - 1;
    }
    return out;
  }
  // TypeScript: strings, template literals (their text, not what ${} holds), comments, regular expressions (their body:
  // "[masked]" in one is a class, so it still compiles).
  const braces: number[] = [];
  let depth = 0;
  let last = "";
  /** A template's text from `i` up to its end or a `${`; returns where the code goes on, and whether it is in ${}. */
  const template = (i: number): number => {
    let j = i;
    for (; j < n; j++) {
      if (src[j] === "\\") j++;
      else if (src[j] === "`") break;
      else if (src[j] === "$" && src[j + 1] === "{") {
        out.push([i, j]);
        braces.push(depth);
        depth = 0;
        last = "{";
        return j + 2;
      }
    }
    out.push([i, Math.min(j, n)]);
    last = "`";
    return j + 1;
  };
  for (let i = 0; i < n; ) {
    const c = src[i] as string;
    if (c === "/" && src[i + 1] === "/") {
      out.push([i + 2, eol(i)]);
      i = eol(i);
    } else if (c === "/" && src[i + 1] === "*") {
      const end = src.indexOf("*/", i + 2);
      out.push([i + 2, end < 0 ? n : end]);
      i = end < 0 ? n : end + 2;
    } else if (c === '"' || c === "'") {
      const end = quoted(i + 1, c, false, true);
      if (!/(?:\bfrom|\bimport|\b(?:require|import)\s*\()\s*$/.test(src.slice(Math.max(0, i - 24), i))) out.push([i + 1, end]);
      last = c;
      i = end + 1;
    } else if (c === "`") i = template(i + 1);
    else if (c === "/" && BEFORE_REGEX.test(last)) {
      // A regular expression literal: to its closing slash, outside a [class].
      let j = i + 1;
      for (let inClass = false; j < n && src[j] !== "\n"; j++) {
        if (src[j] === "\\") j++;
        else if (src[j] === "[") inClass = true;
        else if (src[j] === "]") inClass = false;
        else if (src[j] === "/" && !inClass) break;
      }
      out.push([i + 1, Math.min(j, n)]);
      last = "/re";
      i = j + 1;
    } else if (/\d/.test(c)) {
      const j = number(i);
      last = src.slice(i, j);
      i = j;
    } else if (/[\p{L}\p{N}_$]/u.test(c)) {
      let j = i;
      while (j < n && /[\p{L}\p{N}_$]/u.test(src[j] as string)) j++;
      last = src.slice(i, j);
      i = j;
    } else {
      if (c === "{") depth++;
      else if (c === "}" && depth === 0 && braces.length) {
        depth = braces.pop() as number;
        i = template(i + 1);
        continue;
      } else if (c === "}") depth--;
      if (!/\s/.test(c)) last = c;
      i++;
    }
  }
  return out;
}

const WATCHED = Symbol("mask");

let current: Masker | undefined;
let currentKey: string | undefined;

/** The masker of SAP_MASK_FIELDS in this environment; the same one again for the same list, so what it learned stays. */
export function maskerFromEnv(env: Record<string, string | undefined> = process.env): Masker {
  const key = env.SAP_MASK_FIELDS ?? "";
  if (current && currentKey === key) return current;
  return new Masker(parseMaskFields(key));
}

/** Makes the masker of this environment the one every sink uses (the server, the CLI's daemon, the SDK, the runner). */
export function useMasker(env: Record<string, string | undefined> = process.env): Masker {
  const m = maskerFromEnv(env);
  current = m;
  currentKey = env.SAP_MASK_FIELDS ?? "";
  return m;
}

/** The masker every sink uses: the last one `useMasker` set, else this process's SAP_MASK_FIELDS. */
export function masker(): Masker {
  return current ?? useMasker(process.env);
}

/** Makes this masker the one every sink uses (a server given its own). */
export function setMasker(m: Masker): void {
  current = m;
  currentKey = m.entries.join(",");
}

/** With a list, beside each screenshot: what its boxes may miss. */
export const SHOT_LIMIT = "Listed fields and their values are boxed black. Outside its own field a value under 3 characters, or written another way, can still show.";

const SOURCE = new WeakMap<object, { lang: CodeLang; generated: boolean }>();

/**
 * Marks a tool answer's text as source code (a saved workflow, a code draft, an export): maskResult masks it as code of
 * that language (maskCode). `generated`: an export, which maskTest masked (see maskCode).
 */
export function asSource<C extends object>(content: C, lang: CodeLang = "ts", generated = false): C {
  SOURCE.set(content, { lang, generated });
  return content;
}

/** A tool's answer with its texts and its data masked; images as they are: the driver boxed a screenshot (surfaces/browser/mask.ts, surfaces/sapgui/mask.ts). */
export function maskResult<R extends { content?: unknown; structuredContent?: unknown }>(m: Masker, r: R): R {
  if (!m.on || !r || typeof r !== "object") return r;
  const one = (c: { type?: string; text?: unknown }) => {
    if (c?.type !== "text" || typeof c.text !== "string") return c;
    const code = SOURCE.get(c);
    return { ...c, text: code ? m.maskCode(c.text, code.lang, code.generated) : m.text(c.text) };
  };
  const content = Array.isArray(r.content) ? r.content.map(one) : r.content;
  return { ...r, content, ...(r.structuredContent !== undefined ? { structuredContent: m.json(r.structuredContent) } : {}) };
}

/** Tests: forget the current masker. */
export function resetMasker(): void {
  current = undefined;
  currentKey = undefined;
}
