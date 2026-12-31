/**
 * The view of a Web Dynpro screen, from what the page reader found
 * (page.ts). Pure: no Chrome.
 *
 * The lines are those of the Web GUI view: a header, a `WINDOW` line per
 * window (the main window, then each popup, the top one last), then one
 * control per line, `<id>  <kind>  <label and value>  (<states>)`:
 *
 *     WEBDYNPRO /ZTEST/ORDER  CONFIG /ZTEST/ORDER_CFG  SYSTEM ZTS (100)
 *     WINDOW main  "Display Test Order 4711"
 *     toolbar_edit  button  Edit  (Ctrl+E)
 *     panel_stack  tabs  General | [Items] | Notes
 *     SECTION Header
 *     fgl2_5e7a0c3d  field  Carrier = ""  (edit, required, f4)
 *     items  tree  "All Items"  rows 3 (visible 10); columns: Item | Quantity
 *       row 0: [-] Vehicle 1 | 2
 *     MESSAGES  E: Enter a carrier
 *
 * Ids are handles of Web Dynpro's stable ids (core/webdynpro-ids.ts); the full view
 * (`compact` false) shows the stable ids whole. A control without a stable
 * id is named by its place in its window (`popup1/btn[0]`). A table's rows are
 * numbered in the whole table, from 0; columns empty in every row drawn are
 * named once instead of repeated.
 *
 * Behind a popup, the compact view keeps of the main window only what it
 * shows (fields with a value, checked boxes, the tab on show, messages):
 * the rest cannot be used until the popup is closed.
 */
import { closestIds, closestText } from "../../core/ids.js";
import { DROPDOWN_OPTIONS, leftOutLine } from "../../view/compact.js";
import { STUB_ROWS, VIEW_BUDGET } from "../../core/reads.js";
import { ActionError } from "../../core/types.js";
import { LOGON_REFUSAL } from "../../guard/words.js";
import type { WdaFacts } from "./facts.js";
import { resolveWda, wdaHandles } from "../../core/webdynpro-ids.js";
import type { WdaControl, WdaPage, WdaRow, WdaWindow } from "./page.js";

export interface WdaViewOptions {
  /** Handles and the compact rules (default); false: stable ids whole, every line. */
  compact?: boolean;
  /** Compact: cut the rows of the longest tables when the view is longer than this (VIEW_BUDGET); 0 never cuts. */
  maxChars?: number;
  /** "S4H (300)". */
  system?: string;
  /** Web Dynpro is still working on a step (its busy indicator, or a request of the frame in flight). */
  busy?: boolean;
}

/**
 * The last line of a view read while Web Dynpro is still working on a step: the screen will change. The guard reads
 * it (view/screen.ts `stillWorking`): nothing is judged or run on such a screen.
 */
export const WDA_BUSY = "NOTE SAP is still working on a step: this screen is from before it and will change. Look again in a moment, and act when the step has ended.";

/** A text area's lines on one line, "\\n" between them (a backslash and an n), as Web GUI's view writes a text. */
const oneLine = (s: string) => s.replace(/\r\n?|\n/g, "\\n");
const quote = (s: string) => `"${oneLine(s).replace(/"/g, "'")}"`;

/**
 * The line of the error page Lightspeed shows over the app (page.ts `WdaPage.error`, SAP-157): first after the header,
 * so the agent reads it before the controls behind it, which take no click.
 */
export function wdaErrorLine(error: string): string {
  return `ERROR PAGE  ${error ? quote(error) : "(its text cannot be read: sap_screenshot shows it)"}  Web Dynpro shows this server error over the app, which takes no input now: start the app again.`;
}

/** The view's header: application, configuration, system. */
export function wdaHead(f: Pick<WdaFacts, "app" | "config">, system: string): string {
  return [`WEBDYNPRO ${f.app || "?"}`, f.config && f.config !== f.app ? `CONFIG ${f.config}` : "", system ? `SYSTEM ${system}` : ""].filter(Boolean).join("  ");
}

/** The cells of a row, only in the columns kept. */
function rowLine(r: WdaRow, keep: number[], tree: boolean): string {
  const cells = keep.map((i) => r.cells[i] ?? "");
  let first = "";
  if (tree) {
    const mark = r.open === true ? "[-] " : r.open === false ? "[+] " : "";
    first = `${"  ".repeat(r.level ?? 0)}${mark}`;
  }
  return `  row ${r.index}: ${first}${cells.join(" | ")}${r.selected ? "  (selected)" : ""}`;
}

/** The line of one control, and the lines of its rows. */
function controlLines(c: WdaControl, id: string, compact: boolean, short = false, rows?: { from: number; to: number }): string[] {
  const at = id ? `${id}  ` : "";
  const st = (s: string[]) => (s.length ? `  (${s.join(", ")})` : "");
  switch (c.kind) {
    case "button":
    case "link":
      return [`${at}${c.kind}  ${c.label}${st(c.states)}`];
    case "field":
      return [`${at}field  ${c.label} = ${quote(c.value ?? "")}${st(c.states)}`];
    case "dropdown": {
      const o = c.options ?? [];
      const opts = !o.length ? "" : !compact || o.length <= DROPDOWN_OPTIONS ? `  ${o.length} options: ${o.join(", ")}` : `  (${o.length} options)`;
      return [`${at}dropdown  ${c.label} = ${quote(c.value ?? "")}${st(c.states)}${opts}`];
    }
    case "checkbox":
    case "radio": {
      const [box = " ", ...rest] = c.states;
      return [`${at}${c.kind}  [${box}] ${c.label}${st(rest)}`];
    }
    case "text":
      return [`${at}text  ${oneLine(c.value ?? "")}`];
    case "section":
      return [`SECTION ${c.label}`];
    case "tabs":
      return [`${at}tabs  ${(c.options ?? []).map((o, i) => (i === c.selected ? `[${o}]` : o)).join(" | ")}`];
    case "roadmap":
      return [`${at}roadmap  ${(c.options ?? []).map((o, i) => (i === c.selected ? `[${o}]` : o)).join(" > ")}`];
    case "table":
    case "tree": {
      const t = c.table;
      if (!t) return [];
      // Columns with a value in some row drawn; the others are named once.
      const keep = t.cols.map((_, i) => i).filter((i) => !t.rows.length || t.rows.some((r) => !!r.cells[i]) || (t.tree && i === 0));
      const empty = t.cols.filter((x, i) => !keep.includes(i) && /\S/.test(x));
      const cols = keep.map((i) => t.cols[i] || `column ${i}`);
      const title = c.label ? `${quote(c.label)}  ` : "";
      const head = `${at}${c.kind}  ${title}rows ${t.total} (visible ${t.visible}${t.first ? `, first ${t.first}` : ""}); columns: ${cols.join(" | ")}${empty.length ? `; empty: ${empty.join(", ")}` : ""}`;
      const asked = rows ? t.rows.filter((r) => r.index >= rows.from && r.index <= rows.to) : t.rows;
      const lines = short ? asked.slice(0, STUB_ROWS) : asked;
      const out = [head, ...lines.map((r) => rowLine(r, keep, t.tree))];
      if (short && asked.length > lines.length)
        out.push(
          leftOutLine(
            id || c.label,
            asked.length - lines.length,
            asked.slice(lines.length).map((r) => r.index),
          ),
        );
      if (rows && !asked.length) out.push(`  (rows ${rows.from} to ${rows.to} are not drawn: the table shows rows ${t.rows[0]?.index ?? 0} to ${t.rows.at(-1)?.index ?? 0} now)`);
      if (!t.rows.length && t.total > 0) out.push("  (no row drawn yet)");
      const shown = t.rows.length;
      const more = t.total - shown;
      if (!rows && shown && more > 0) out.push(`  ... ${more} more rows not drawn (shown: ${t.rows[0]?.index} to ${t.rows[shown - 1]?.index})`);
      return out;
    }
    default:
      return [];
  }
}

/** What the main window keeps behind a popup: what it shows, not what can be used. */
function keptBehind(c: WdaControl): boolean {
  if (c.kind === "field" || c.kind === "dropdown") return !!c.value;
  if (c.kind === "checkbox" || c.kind === "radio") return c.states[0] === "x";
  return c.kind === "tabs" || c.kind === "section" || c.kind === "message";
}

function windowLines(w: WdaWindow, title: string, idOf: (c: WdaControl) => string, compact: boolean, behind: boolean, cut: Set<WdaControl>): string[] {
  const out = [`WINDOW ${w.name}  ${quote(title)}`];
  let dropped = 0;
  const messages: string[] = [];
  for (const c of w.controls) {
    if (c.kind === "message") {
      messages.push(`${c.label}: ${c.value ?? ""}`);
      continue;
    }
    if (behind && compact && !keptBehind(c)) {
      dropped++;
      continue;
    }
    out.push(...controlLines(c, idOf(c), compact, cut.has(c)));
  }
  // Sections with nothing under them (all left out behind the popup, or empty) say nothing.
  const lines = out.filter((l, i) => !(l.startsWith("SECTION ") && (i === out.length - 1 || out[i + 1]?.startsWith("SECTION "))));
  if (dropped) lines.push(`  (${dropped} more lines behind the popup: buttons, links, empty fields, tables; sap_look full=true shows them)`);
  if (messages.length) lines.push(`MESSAGES  ${messages.join("; ")}`);
  return lines;
}

/** The kinds of control that take actions, and the word of their place-numbered id. */
const PLACE: Partial<Record<WdaControl["kind"], string>> = { button: "btn", link: "lnk", field: "fld", dropdown: "cmb", checkbox: "chk", radio: "rad", tabs: "tabs", table: "tbl", tree: "tree", roadmap: "rm" };

/**
 * The id of each control of a screen, as the view shows it: the handle of its stable id (compact) or the stable id
 * whole; a control without one (the buttons of a popup of Web Dynpro's own, apps without stable ids) by its place:
 * `popup1/btn[0]`, the first button of the first popup. Texts and sections have none.
 */
export function wdaIds(page: WdaPage, compact = true): Map<WdaControl, string> {
  const sids = page.windows.flatMap((w) => w.controls.map((c) => c.sid)).filter(Boolean);
  const h = compact ? wdaHandles(sids) : new Map(sids.map((s) => [s, s]));
  const out = new Map<WdaControl, string>();
  for (const w of page.windows) {
    const n = new Map<string, number>();
    for (const c of w.controls) {
      if (c.sid) out.set(c, h.get(c.sid) ?? c.sid);
      else {
        const word = PLACE[c.kind];
        if (!word) continue;
        const i = n.get(word) ?? 0;
        n.set(word, i + 1);
        out.set(c, `${w.name}/${word}[${i}]`);
      }
    }
  }
  return out;
}

/** The view of a Web Dynpro screen. Pure. */
export function wdaView(f: WdaFacts, page: WdaPage | undefined, options: WdaViewOptions = {}): string {
  const compact = options.compact ?? true;
  const head = wdaHead(f, options.system ?? "");
  if (f.logon) return [head, `WINDOW main  ${quote(f.title)}`, `NOTE this is the SAP logon page. ${LOGON_REFUSAL}.`].join("\n");
  const busy = options.busy ? [WDA_BUSY] : [];
  if (!page) return [head, `WINDOW main  ${quote(f.title)}`, "NOTE the screen could not be read (still loading?): look again in a moment. sap_screenshot shows it.", ...busy].join("\n");
  const ids = wdaIds(page, compact);
  const idOf = (c: WdaControl) => ids.get(c) ?? "";
  const render = (cut: Set<WdaControl>) => {
    const lines = [head, ...(page.error !== undefined ? [wdaErrorLine(page.error)] : [])];
    const popups = page.windows.length > 1;
    for (const w of page.windows) {
      const title = w.name === "main" ? f.title : w.title;
      lines.push(...windowLines(w, title, idOf, compact, w.name === "main" && popups, cut));
    }
    return lines.join("\n");
  };
  // Too long: the rows of the longest tables are cut, each to its first STUB_ROWS, until the view fits.
  const max = options.maxChars ?? VIEW_BUDGET;
  const cut = new Set<WdaControl>();
  let text = render(cut);
  if (compact && max > 0 && text.length > max) {
    const long = page.windows
      .flatMap((w) => w.controls)
      .filter((c) => (c.table?.rows.length ?? 0) > STUB_ROWS)
      .sort((a, b) => (b.table?.rows.length ?? 0) - (a.table?.rows.length ?? 0));
    for (const c of long) {
      cut.add(c);
      text = render(cut);
      if (text.length <= max) break;
    }
  }
  return [text, ...busy].join("\n");
}

/** A DOM id of one rendering ("WD0736"): it changes with every round trip, so it names nothing. */
const DOM_ID = /^WD[0-9A-F]{2,}$/i;

/**
 * The control a handle or place id from the view names on this screen, and the id the view gives it. Throws an
 * ActionError that says why when it names none or several, or is one of Web Dynpro's DOM ids. Pure.
 */
export function wdaFind(page: WdaPage, ident: string): { c: WdaControl; id: string; window: string } {
  const ids = wdaIds(page);
  const windowOf = (c: WdaControl) => page.windows.find((w) => w.controls.includes(c))?.name ?? "main";
  const want = ident.trim();
  const byPlace = [...ids].find(([, id]) => id.toLowerCase() === want.toLowerCase() && id.includes("/"));
  if (byPlace) return { c: byPlace[0], id: byPlace[1], window: windowOf(byPlace[0]) };
  const all = [...ids.keys()].filter((c) => c.sid);
  const r = resolveWda(
    all.map((c) => c.sid),
    want,
  );
  if ("none" in r) {
    if (DOM_ID.test(want)) throw new ActionError(`"${want}" is Web Dynpro's id of one rendering: it changes with every round trip. Use an id from sap_look.`);
    throw new ActionError(`No control "${want}" on this screen${closestText(closestIds([...ids.values()], want, 3, true))}. Use an id from sap_look (the screen may have changed).`);
  }
  const handles = wdaHandles(all.map((c) => c.sid));
  if ("several" in r) throw new ActionError(`"${want}" names ${r.several.length} controls on this screen: ${r.several.slice(0, 8).map((s) => handles.get(s) ?? s).join(", ")}. Use one of these ids.`);
  // The last on the screen: a popup's control before the main window's.
  const c = all.filter((x) => x.sid === r.sid).at(-1) as WdaControl;
  return { c, id: ids.get(c) ?? c.sid, window: windowOf(c) };
}

/** The view of one control (`sap_look` with an id): its line and all its rows and entries; with `rows`, those of them drawn. */
export function wdaControlView(page: WdaPage, ident: string, rows?: { from: number; to: number }): string {
  const { c, id } = wdaFind(page, ident);
  return controlLines(c, id, false, false, rows).join("\n");
}
