/**
 * What changed between two views of the same screen.
 *
 * After an action the agent already holds the view it got last. When the
 * screen is still the same one (same header line, same windows) and little
 * changed, the answer is the changed lines instead of the whole view:
 *
 *   CHANGED 2 of 64 lines on VA02 · "Change Sales Order: Overview" (same screen; every other line is unchanged):
 *   ~ ctxtVBAK-VBELN  field  Order = "4969"  (edit)
 *   + sbar  status  S: Consider the subsequent documents
 *   - lblX  label  gone
 *   = cntlGRID1/shell  grid  52 rows; columns: ...
 *   ~   row 3: 4972 | 21.01.1997
 *
 * `~` a line whose content changed (the new line), `+` a new line, `-` a
 * line that is gone, `=` an unchanged line shown for context: the control
 * whose rows follow. A line is a control (keyed by its id) or a row of the
 * control above it. A control whose rows changed for the most part is given
 * whole: `~` its line, then all its rows as they are now. Four or more fields
 * that only closed for input (or opened again) share one line.
 */
import { writtenLast } from "../core/ids.js";

/** The id of a control line: everything before the first two spaces. */
const keyOf = (line: string): string => line.split("  ", 1)[0] ?? line;

/**
 * A Fiori view (src/surfaces/fiori): a `FIORI` header, a `PAGE title (hash)` line, then one line per control, nested
 * by indentation, each with its `#id`; popups are `POPUP` lines. Its lines are keyed by that id (a line
 * without one by its first word; the disabled buttons of a parent, one `DISABLED #a "A", #b "B"` line, by its first id), each line on its own: the indentation is nesting, not the rows of a grid.
 */
export const isFioriView = (view: string): boolean => view.startsWith("FIORI");
const fioriKey = (line: string): string => {
  // A DISABLED line by its first button: each group pairs with itself, not with the group in the same place.
  const off = /^\s*DISABLED (#[^\s,]+)/.exec(line);
  if (off) return `DISABLED ${off[1]}`;
  return /(?:^|\s)#(\S+)/.exec(line)?.[0].trim() ?? line.trim().split(/\s/, 1)[0] ?? line;
};

interface Block {
  key: string;
  head: string;
  rows: string[];
}

function blocks(view: string): Block[] {
  const out: Block[] = [];
  const seen = new Map<string, number>();
  const fiori = isFioriView(view);
  for (const line of view.split("\n")) {
    const last = out[out.length - 1];
    if (fiori) {
      const k = fioriKey(line);
      const n = seen.get(k) ?? 0;
      seen.set(k, n + 1);
      out.push({ key: n ? `${k}#${n}` : k, head: line, rows: [] });
      continue;
    }
    if (line.startsWith(" ") && last) {
      last.rows.push(line);
      continue;
    }
    const k = line.startsWith("WINDOW ") ? line : keyOf(line);
    const n = seen.get(k) ?? 0;
    seen.set(k, n + 1);
    out.push({ key: n ? `${k}#${n}` : k, head: line, rows: [] });
  }
  return out;
}

/** The key of a row inside its control: "row 3", a tree node's key, else the line itself. */
function rowKey(row: string): string {
  return /^ +(row \d+)[ :(]/.exec(row)?.[1] ?? /\{node ([^}]*)\}$/.exec(row)?.[0] ?? row;
}

/**
 * A control's line given only for context (`=`, its rows changed): the
 * agent has it from the view before, so a grid's or tree's column list is
 * left out; it can be long (100 columns), and it did not change.
 */
function contextHead(head: string, o: DiffOptions = {}): string {
  if (/ {2}(grid|tree) {2}/.test(head)) return head.replace(/; columns: .*$/, "; columns as before");
  // DIAG (src/surfaces/diag/decoder/view.ts): a table's or grid's columns inline after its counts, a tree's after its nodes.
  if (o.wholeHeads) return head;
  const diag = diagColumns(head);
  if (diag) return `${diag.head.slice(0, -2)} as before`;
  return /^(?:r\d+ {2})?tree \S/.test(head) ? head.replace(/; columns: .*$/, "; columns as before") : head;
}

/** How a diff is written. */
export interface DiffOptions {
  /**
   * The agent's last view was the full one (sap_look full), not the view the diff counts from: a DIAG table's,
   * grid's or tree's columns are given whole, never "as before" (the full view lists columns the compact leaves out).
   */
  wholeHeads?: boolean;
  /** The view before was of another route of the same app (sameApp): the header says so, and its `~ PAGE` line shows where. */
  route?: boolean;
}

/** What marks a field SAP changed by itself, not the agent. */
export const SET_BY_SAP = "(set by SAP)";

/**
 * What the mark means, once under an answer that has one (bench 2026-12-08, MD-02/MD-05: agents asked the user about
 * SAP's own defaulting as an effect the task did not mention).
 */
export const SET_BY_SAP_MEANS = `${SET_BY_SAP}: SAP filled or changed it itself, as for anyone making this entry: not your change, nor an effect to stop or ask about. Go on unless the task is about that field.`;

/** A field's id on its line: SAP GUI, Web GUI, DIAG and Web Dynpro (`id  field  ...`), or a Fiori input, box or dropdown. */
const FIELD = /^(\S+) {2}(?:field|checkbox|radio|dropdown) {2}/;
const FIORI_FIELD =
  /^\s*(?:[\w]+\.)*(?:Input|MultiInput|SFBMultiInput|TextArea|CheckBox|RadioButton|Switch|ComboBox|MultiComboBox|Select|SmartField|DatePicker|DateTimePicker|TimePicker|DateRangeSelection|DynamicDateRange|StepInput|MaskInput) #(\S+)/;
export const fieldId = (line: string, fiori: boolean): string | undefined => (fiori ? FIORI_FIELD : FIELD).exec(line)?.[1];

/** What a field's line holds as values: its quoted texts and its boxes, not its state ("(read-only)", "(f4)", a Fiori binding). */
export const valuesOf = (line: string): string => valueParts(withoutCtx(line)).join(" ");

/**
 * The quoted texts (with their \-escapes) and the boxes ("[x]", "[ ]") of a line, in order. A scan: a regular
 * expression for them is slow on a line of many unclosed quotes. A quote left open ends no text, as the expression did.
 */
function valueParts(line: string): string[] {
  const out: string[] = [];
  // Once a quote is left open to the end, every later quote is too (each was escaped in that scan): boxes only.
  let open = false;
  let i = 0;
  while (i < line.length) {
    const c = line[i];
    if (c === "[" && (line[i + 1] === "x" || line[i + 1] === " ") && line[i + 2] === "]") {
      out.push(line.slice(i, i + 3));
      i += 3;
    } else if (c === '"' && !open) {
      let j = i + 1;
      while (j < line.length && line[j] !== '"') j += line[j] === "\\" ? 2 : 1;
      if (j >= line.length) {
        open = true;
        i++;
        continue;
      }
      out.push(line.slice(i, j + 1));
      i = j + 1;
    } else i++;
  }
  return out;
}

/** A line without its `{ctx:...}` bindings; a scan, as a regular expression is slow on many unclosed "{ctx:". */
function withoutCtx(line: string): string {
  let out = "";
  let at = 0;
  for (;;) {
    const start = line.indexOf("{ctx:", at);
    if (start < 0) return out + line.slice(at);
    const end = line.indexOf("}", start);
    if (end < 0) return out + line.slice(at);
    out += line.slice(at, start);
    at = end + 1;
  }
}

/**
 * Is the control of a view's line one the agent acted on (`acted`, as it wrote the id)? The same id; a path or an app
 * prefix before it (`wnd[0]/usr/ctxtX`, `app--X`); a field's SAP name (`X`, the view's `txtX`); or a part inside it
 * or around it (a Fiori smart field `X::Field` and its input `X::Field-input`).
 */
export function sameControl(line: string, acted: string): boolean {
  const a = line.replace(/^#/, "");
  const b = acted.replace(/^#/, "").replace(/^id=/, "");
  if (!a || !b) return false;
  // A part inside it; a criterion's -HIGH field is not its name's (the resolver takes -LOW).
  const part = (x: string, y: string) => x.startsWith(`${y}-`) && x.slice(y.length) !== "-HIGH";
  if (a === b || part(a, b) || part(b, a)) return true;
  if (["/", "--", "::"].some((sep) => a.endsWith(`${sep}${b}`) || b.endsWith(`${sep}${a}`))) return true;
  // A Fiori handle cut at "-", ":" or "." (src/surfaces/fiori/page/look.ts idsOf), against the whole id the act ran with.
  const tail = (x: string, y: string) => y.length >= 4 && x.length > y.length && !/[/[]/.test(x) && x.endsWith(y) && /[-:.]/.test(x.charAt(x.length - y.length - 1));
  if (tail(a, b) || tail(b, a)) return true;
  // A SAP GUI field as the resolver takes it (src/surfaces/sapgui/resolve.ts): by its SAP name (VBKD-BSTKD for txtVBKD-BSTKD),
  // with another type before it (ctxtRF05L-BELNR for txtRF05L-BELNR), a criterion by its name (MS_MATNR, its -LOW
  // field) or its field without the report's prefix (WERKS-LOW for MS_WERKS-LOW).
  const x = sapName(a);
  const y = sapName(b);
  if (!x || !y) return false;
  if (x === y || x === `${y}-LOW` || y === `${x}-LOW`) return true;
  return /-(?:LOW|HIGH)$/.test(x) && /-(?:LOW|HIGH)$/.test(y) && (x.endsWith(`_${y}`) || y.endsWith(`_${x}`));
}

/** A SAP GUI field's name in an id (`wnd[0]/usr/ctxtVBKD-BSTKD`, `txtVBKD-BSTKD`, `VBKD-BSTKD`): without its path and type. */
function sapName(id: string): string | undefined {
  return /^(?:txt|ctxt|chk|rad|cmb|pwd)?([A-Z0-9_%/][A-Z0-9_%/-]*)$/.exec(writtenLast(id))?.[1];
}

/** What a table's or a grid's columns become when the agent was given them last on the same visit to a screen. */
export const LISTED = "as listed before";

/**
 * A DIAG table control's or grid's line (src/surfaces/diag/decoder/view.ts), its columns
 * inline after the counts: `r16  table NAME "All items"  2 rows (2 with data
 * on show), 109 columns: Item VBAP-POSNR | ...`, `r3  grid X (shell 7)  52
 * rows, 12 columns: ...`. `head` ends with "columns: "; `control` is the
 * control's own name ("table NAME", "grid X (shell 7)"), not its row: two
 * grids of a splitter share a row. Found with indexOf: a lazy regex is slow
 * on a line of 2,000 characters.
 */
export function diagColumns(line: string): { head: string; legend: string; control: string } | undefined {
  // The compact view's table control, in the grammar of the other surfaces: `tblSAPMV45ATCTRL  table  rows 2 (...), 109 columns: ...`.
  const tbl = /^(\S+) {2}table {2}/.exec(line);
  const kind = tbl ? undefined : /^(?:r\d+ {2})?(table|grid) (?=\S)/.exec(line);
  if (!kind && !tbl) return undefined;
  const at = line.indexOf(" columns: ");
  if (at < 0 || !/, \d+$/.test(line.slice(0, at))) return undefined;
  if (tbl) return { head: line.slice(0, at + 10), legend: line.slice(at + 10), control: `table ${tbl[1]}` };
  if (!kind) return undefined;
  const rest = line.slice(kind[0].length);
  const name = kind[1] === "table" ? rest.split(" ", 1)[0] : rest.split("  ", 1)[0];
  return { head: line.slice(0, at + 10), legend: line.slice(at + 10), control: `${kind[1]} ${name}` };
}

/**
 * A DIAG table's or grid's line that changed (its row counts) while its
 * columns did not: those are "as before", as on a line given for context.
 * Both lines are as the driver read them (views.ts diagWhole).
 */
function changedHead(old: string, head: string, o: DiffOptions = {}): string {
  const a = diagColumns(old);
  const b = diagColumns(head);
  if (!a || !b || o.wholeHeads) return head;
  // The same control's, with the same columns: another control at the row (a tab) is given whole.
  return a.control === b.control && a.legend === b.legend && b.legend.length > 120 ? `${b.head.slice(0, -2)} as before` : head;
}

/** The lines that say where the agent is: the header and the windows (a Fiori view: its page and popups). */
function frame(view: string): string {
  return [view.split("\n", 1)[0] ?? "", ...windows(view)].join("\n");
}

/** The `WINDOW` lines of a view; of a Fiori view, its `PAGE` line and its `POPUP` lines (each a window over the page). */
const windows = (view: string): string[] => {
  const fiori = isFioriView(view);
  return view.split("\n").filter((l) => l.startsWith("WINDOW ") || (fiori && (l.startsWith("PAGE ") || l.startsWith("POPUP "))));
};

/**
 * Is `over` the screen of `view` with popups above it: the same main window, and more windows? The lines of the main
 * window that `over` shows beside its popups must be controls of `view` too: a window keeps its title on another screen
 * (MM60's selection screen and its list are both "Materials List"; field test 2026-12-12: F8 from the selection screen,
 * where F4 had opened a popup, was answered "NO CHANGE" since the list before it).
 */
export function popupOver(over: string, view: string): boolean {
  const a = windows(over);
  const b = windows(view);
  if (!(b.length > 0 && a.length > b.length && b.every((w, i) => a[i] === w))) return false;
  if (isFioriView(over)) return true;
  const lines = over.split("\n");
  const below = lines.findIndex((l) => l === b.at(-1));
  const above = lines.findIndex((l, i) => i > below && l.startsWith("WINDOW "));
  const ids = new Set(blocks(view).map((k) => k.key.replace(/#\d+$/, "")));
  // The status bar stays beside a popup (compact.ts keepBehind) and its message may be gone below: it proves nothing.
  return lines.slice(below + 1, above < 0 ? undefined : above).every((l) => l.startsWith(" ") || /\bsbar\b|  status  /.test(l) || ids.has(keyOf(l)));
}

/** Do the two views show the same screen: same transaction, program, screen number, and the same windows with the same titles? */
export function sameScreen(a: string, b: string): boolean {
  return frame(a) === frame(b);
}

/** The app intent of a Fiori view's PAGE line (`#Customer-manage` of `PAGE t (#Customer-manage&/C_X(...))`), or "". */
const intentOf = (page: string): string => {
  const at = page.indexOf(" (#");
  return at < 0 ? "" : (/^#[^&?/,)\s]+/.exec(page.slice(at + 2))?.[0] ?? "");
};

/**
 * Two Fiori views of one app whose route changed (a Go, a draft saved, an object page of its list): the same header
 * and popups, and PAGE lines of the same app intent. Their diff is worth giving when most lines are shared (views.ts).
 */
export function sameApp(a: string, b: string): boolean {
  if (!isFioriView(a) || !isFioriView(b)) return false;
  const wa = windows(a);
  const wb = windows(b);
  const page = (l: string) => (l.startsWith("PAGE ") ? `PAGE ${intentOf(l)}` : l);
  if (wa.length !== wb.length || (a.split("\n", 1)[0] ?? "") !== (b.split("\n", 1)[0] ?? "")) return false;
  const pa = wa.find((l) => l.startsWith("PAGE "));
  if (!pa || !intentOf(pa)) return false;
  return wa.every((l, i) => page(l) === page(wb[i] as string));
}

interface Flip {
  /** Where the control's line is in the diff. */
  at: number;
  id: string;
}

const CURSOR = "  (cursor here)";

/**
 * Did this control only close for input ("closed") or open again ("opened")?
 * SAP closes every field of a screen while it shows a warning or an error,
 * and opens them when the message is answered: the value did not change.
 */
function inputFlip(before: string, after: string): "closed" | "opened" | undefined {
  const a = before.replace(CURSOR, "");
  const b = after.replace(CURSOR, "");
  if (a.includes("  (edit)") && a.replace("  (edit)", "  (read-only)") === b) return "closed";
  if (a.includes("  (read-only)") && a.replace("  (read-only)", "  (edit)") === b) return "opened";
  return undefined;
}

/** From this many fields on, fields that only closed or opened share one line of the diff. */
const FOLD_FROM = 4;

/**
 * Many fields that only closed for input (or opened again) become one line
 * that counts and names them, in place of the first: twenty lines that say
 * "read-only" hide the message that closed them.
 */
function foldFlips(out: string[], flips: Flip[], what: string): string[] {
  if (flips.length < FOLD_FROM) return out;
  const drop = new Set(flips.map((f) => f.at));
  const first = flips[0]?.at;
  const ids = flips.map((f) => f.id.replace(/#\d+$/, ""));
  const line = `~ ${flips.length} fields ${what}: ${ids.slice(0, 3).join(", ")}${ids.length > 3 ? ", ..." : ""}`;
  // Indexes are kept (a second fold counts in the same lines): a folded line leaves GONE, removed at the end.
  return out.map((l, i) => (i === first ? line : drop.has(i) ? GONE : l));
}
const GONE = "\u0000";

export interface ViewDiff {
  /** The diff as text, with its header line. */
  text: string;
  /** Lines of the new view that are new or changed. */
  changed: number;
  /** Lines of the old view that are gone. */
  gone?: number;
  /** Lines of the new view. */
  total?: number;
}

/**
 * The changes from `prev` to `next`. `since` goes into the header line, for a
 * view that is not the one just before ("since this screen was last shown").
 */
export function diffViews(prev: string, next: string, since = "", popupsClosed: string[] = [], o: DiffOptions = {}): ViewDiff {
  const total = next.split("\n").length;
  const at = whereLine(next);
  const on = at ? ` on ${at}` : " on the screen";
  // Popups that closed to lead back here are named: the next action lands on this screen, not on them.
  const names = popupsClosed.map((w) => windowName(w).replace(/^wnd\[\d+\] /, "")).join(", ");
  const back = names ? `, back from the popup ${names}` : since;
  const from = names ? "since before it; " : "";
  // Neither answer sends the agent to look again (bench 2026-12-04: "sap_look shows it" drew a look after most acts).
  if (prev === next) return { text: `NO CHANGE${on}${back} (${total} lines, exactly as ${names ? "you saw them before it" : "in your last view"}).`, changed: 0 };
  const before = new Map(blocks(prev).map((b) => [b.key, b]));
  // A Fiori line marked off screen (a row the agent holds, kept in the view after it left the viewport: surfaces/fiori/page/look.ts
  // Ui5LookOptions.held) is the same line: a page scroll changes no row.
  const fiori = isFioriView(next);
  const sameHead = (a: string, b: string): boolean => a === b || (fiori && a.replace(MARKED_OFF, "") === b.replace(MARKED_OFF, ""));
  const out: string[] = [];
  // Lines of the new view that are new or changed, and lines of the old one that are gone: counted apart, "of" the
  // new view's lines (bench 2026-12-07: "CHANGED 48 of 45 lines" counted the gone lines too).
  let changed = 0;
  let gone = 0;
  const seen = new Set<string>();
  // Fields whose only change is that they closed for input, or opened again (see foldFlips).
  const closed: Flip[] = [];
  const opened: Flip[] = [];
  for (const b of blocks(next)) {
    seen.add(b.key);
    const old = before.get(b.key);
    if (!old) {
      out.push(`+ ${b.head}`, ...b.rows.map((r) => `+ ${r}`));
      changed += 1 + b.rows.length;
      continue;
    }
    const headChanged = !sameHead(old.head, b.head);
    const rowsSame = old.rows.length === b.rows.length && old.rows.every((r, i) => r === b.rows[i]);
    if (!headChanged && rowsSame) continue;
    if (rowsSame) {
      const flip = inputFlip(old.head, b.head);
      if (flip) (flip === "closed" ? closed : opened).push({ at: out.length, id: b.key });
      out.push(`~ ${changedHead(old.head, b.head, o)}`);
      changed++;
      continue;
    }
    const oldRows = new Map(old.rows.map((r) => [rowKey(r), r]));
    const newKeys = new Set(b.rows.map(rowKey));
    const rowLines: string[] = [];
    let rowChanges = 0;
    let lastSame: string | undefined;
    for (const r of b.rows) {
      const was = oldRows.get(rowKey(r));
      if (was === r) {
        lastSame = r;
        continue;
      }
      // An unchanged row before new ones says where they are.
      if (was === undefined && lastSame !== undefined) rowLines.push(`= ${lastSame}`);
      lastSame = undefined;
      rowLines.push(`${was === undefined ? "+" : "~"} ${r}`);
      rowChanges++;
    }
    const goneRows = old.rows.filter((r) => !newKeys.has(rowKey(r)));
    if ((rowChanges + goneRows.length) * 2 > Math.max(b.rows.length, 1) + 1) {
      // Most rows changed (a scroll, a new list): the control as it is now.
      out.push(`~ ${changedHead(old.head, b.head, o)}`, ...b.rows.map((r) => `  ${r}`));
      changed += 1 + b.rows.length;
      continue;
    }
    out.push(headChanged ? `~ ${changedHead(old.head, b.head, o)}` : `= ${contextHead(b.head, o)}`, ...rowLines, ...goneRows.map((r) => `- ${r}`));
    changed += rowChanges + (headChanged ? 1 : 0);
    gone += goneRows.length;
  }
  for (const [k, b] of before)
    if (!seen.has(k)) {
      out.push(`- ${b.head}`);
      gone += 1 + b.rows.length;
    }
  let lines = foldFlips(foldFlips(out, closed, "closed for input (read-only now), values as before"), opened, "open for input again (edit), values as before").filter((l) => l !== GONE);
  if (fiori) lines = foldGone(lines);
  if (!lines.length && !changed && !gone) return { text: `NO CHANGE${on}${back} (${total} lines as in your last view; some are outside the viewport now).`, changed: 0 };
  return { text: [`CHANGED ${changed} of ${total} lines${gone ? ` (${gone} gone)` : ""}${on}${back} (${from}${o.route ? "same app, the page changed" : "same screen"}; every other line is unchanged):`, ...lines].join("\n"), changed, gone, total };
}

/** The mark of a Fiori line drawn outside the viewport (view/query.ts OFF_SCREEN). */
const MARKED_OFF = / \(off screen: (?:above|below|aside)\)$/;

/** From this many lines on, the lines of a Fiori view that are gone share one line of the diff. */
const GONE_FROM = 4;

/**
 * A Fiori view holds what the viewport shows: a section tab or a scroll takes many lines out of it, and
 * each would be repeated whole after "-" (live 2026-11-23: the diff of a section tab was longer than the
 * view). They become one line, in place of the first, that counts them and names a few by their ids.
 */
function foldGone(lines: string[]): string[] {
  const gone = lines.filter((l) => l.startsWith("- "));
  if (gone.length < GONE_FROM) return lines;
  const ids = gone.map((l) => /#\S+/.exec(l)?.[0]).filter((x): x is string => !!x);
  const line = `- ${gone.length} lines left the view (scrolled away or closed)${ids.length ? `: ${ids.slice(0, 3).join(", ")}${ids.length > 3 ? ", ..." : ""}` : ""}`;
  const first = lines.indexOf(gone[0] as string);
  return lines.flatMap((l, i) => (i === first ? [line] : l.startsWith("- ") ? [] : [l]));
}

/** A window's id and title from its `WINDOW` line: `wnd[1] "Detailed Display"`. */
export const windowName = (line: string): string =>
  line.startsWith("POPUP ") ? (/ ("[^"]*")/.exec(line)?.[1] ?? /#\S+/.exec(line)?.[0] ?? line) : (/^WINDOW (\S+) {2}(".*?")?/.exec(line)?.slice(1).filter(Boolean).join(" ") ?? line);

/**
 * Where the agent is, for the diff's first line: the transaction and the
 * window in front (a popup by its id, which its controls start with), as
 * `ZT01 · "Overview"` or `ZT01 · wnd[1] "Information"` (Astra's review,
 * 2026-11-23: a bare "NO CHANGE" after a popup closed did not say where the
 * next action lands). "" when the view names neither.
 */
export function whereLine(view: string): string {
  if (isFioriView(view)) {
    // The page by its title (up to " (#id"), a popup in front by its title. Cut with indexOf: a lazy regex is slow on a long line.
    const line = /^PAGE (.*)$/m.exec(view)?.[1] ?? "";
    const page = line.includes(" (#") ? line.slice(0, line.indexOf(" (#")) : line;
    const pop = windows(view).filter((l) => l.startsWith("POPUP ")).at(-1);
    const popTitle = pop ? (/ "([^"]*)"/.exec(pop)?.[1] ?? /#(\S+)/.exec(pop)?.[1] ?? "") : "";
    return [page ? `"${page}"` : "", popTitle ? `popup "${popTitle}"` : ""].filter(Boolean).join(" · ");
  }
  const tx = /^TRANSACTION (\S+)/.exec(view)?.[1];
  const front = windows(view).at(-1);
  const win = front ? windowName(front).replace(/^wnd\[0\] /, "") : "";
  return [...(tx ? [tx] : []), ...(win ? [win] : [])].join(" · ");
}
