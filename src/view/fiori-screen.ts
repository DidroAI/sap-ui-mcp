/**
 * Reads a native Fiori view back (SAP-230): the full view of the Fiori driver (surfaces/fiori/page/look.ts ui5Look), one UI5 control
 * per line, indented under the control that holds it:
 *
 *   PAGE Manage Sales Orders (#SalesOrder-manageV2&/)
 *   POPUP sap.m.Dialog id=__error1 "Error ...": title="Error" (error)
 *     sap.m.Button id=__mbox-btn-1 text="Close"
 *   sap.ui.mdc.field.FieldMultiInput id=...::SalesOrder-inner "Sales Order": value="7000" (error: ...) (f4)
 *     sap.m.Token id=... text="=7000"
 *
 * The windows are `main` and `popup1`, `popup2`... in the order of the view. Only what is in view is there: a control
 * scrolled away is not. The compact view (`#handle`) gives no controls here, as before.
 */
import type { Step } from "./format.js";
import type { Control, ParsedScreen } from "./screen.js";

const LINE = /^( *)(POPUP )?([A-Za-z][\w.]*) id=(\S+)(.*)$/;
/** What may follow the closing quote of a property: the next property, a state, a table's or a row's text, the binding. */
const AFTER = /^(?:$| (?:[A-Za-z]+="|[([{=]|columns: |data: |row(?: \d+)?: ))/;

const FIELD = /(?:Input|ComboBox|Picker|DateRange|DateRangeSelection|TextArea|SearchField)$/;
/** Controls around a field: their value is that of the field in them, or what they show. */
const WRAPPER = /(?:^|\.)(?:SmartField|Field|FilterField|FieldWrapper)$/;
const TEXT = /(?:^|\.)(?:Text|ExpandableText|FormattedText|Link|SmartLink|ObjectNumber|ObjectStatus|ObjectIdentifier|ObjectAttribute)$/;
const TOKEN = /(?:^|\.)Token$/;
const MESSAGE = /(?:^|\.)Message(?:ListItem|Item)$/;
/** A control whose data has not come: "(not loaded yet: select its section)". */
const NOT_LOADED = /\(not loaded yet\b/;

interface Line {
  c: Control;
  depth: number;
  props: Record<string, string>;
  /** What follows the properties: states, a table's columns, a row, the binding. */
  states: string;
}

/** `title="a" text="b"` at the start of `s`, and what follows. A quote in a value ends it only where the line can go on. */
function properties(s: string): { props: Record<string, string>; rest: string } {
  const props: Record<string, string> = {};
  let at = 0;
  for (;;) {
    const m = /^ ([A-Za-z]+)="/.exec(s.slice(at, at + 40));
    if (!m) break;
    const from = at + m[0].length;
    let end = s.indexOf('"', from);
    while (end >= 0 && !AFTER.test(s.slice(end + 1, end + 40))) end = s.indexOf('"', end + 1);
    if (end < 0) break;
    props[m[1] as string] ??= s.slice(from, end);
    at = end + 1;
  }
  return { props, rest: s.slice(at) };
}

const said = (...parts: (string | undefined)[]) => parts.filter(Boolean).join(" ");

function read(line: string, window: string, inButton: boolean): Line | undefined {
  const m = LINE.exec(line);
  if (!m) return undefined;
  const [, indent = "", popup, ui5 = "", id = "", after = ""] = m;
  const lab = /^ "(.*?)":(?= |$)/.exec(after);
  const named = lab?.[1] ?? "";
  const { props, rest: states } = properties(after.slice(lab?.[0].length ?? 0));
  const name = ui5.slice(ui5.lastIndexOf(".") + 1);
  const text = said(props.title, props.text, props.number, props.numberUnit ?? props.unit);
  let type = name;
  let label = named;
  let value = text || (props.value ?? "");
  if (popup) {
    type = "popup";
    label = props.title ?? "";
  } else if (/(?:^|[^o])Button$/.test(name) && name !== "SegmentedButton") {
    // The button a menu button renders is the menu button again.
    type = inButton ? "part" : "button";
    label = props.text ?? props.title ?? props.tooltip ?? named;
    value = label;
  } else if (/^(?:CheckBox|Switch|RadioButton)$/.test(name)) {
    type = name === "RadioButton" ? "radio" : "checkbox";
    label = named || (props.text ?? props.label ?? "");
    value = String(/^ ?\[x\]/.test(states));
  } else if (name === "Select") {
    type = "dropdown";
    value = /^ ?= "(.*?)"(?= [([{]|$)/.exec(states)?.[1] ?? "";
  } else if (FIELD.test(name) || WRAPPER.test(ui5)) {
    type = "field";
    label = named || (props.label ?? "");
    value = props.value ?? "";
  } else if (name === "ObjectPageSection" || name === "IconTabFilter") {
    type = name === "IconTabFilter" ? "tab" : "section";
    label = props.title ?? props.text ?? named;
    value = states.includes("(selected)") ? "selected" : "";
  } else if (name === "Label") {
    type = "label";
    label = text;
  } else if (/Tile$/.test(name)) {
    // A launchpad tile says what it opens by its header and subheader (SAP-51 defect S: a tile's id UI5 numbers per load).
    label = named || [props.header ?? props.title, props.subheader].filter(Boolean).join(" - ");
  } else if (TEXT.test(ui5)) type = "text";
  else if (states.startsWith(" columns: ")) type = "table";
  else if (/^ row(?: \d+)?: /.test(states)) type = "row";
  // Its data has not come (page/look.ts unbound): no value, whatever the line holds.
  const notLoaded = NOT_LOADED.test(states);
  return { c: { id, type, rest: after.trim(), label, value: notLoaded && type !== "button" ? "" : value, window, ui5, ...(notLoaded ? { notLoaded } : {}) }, depth: indent.length, props, states };
}

/** The controls, windows, title and messages of the full view `lines` (without its header), into `out`. */
export function readFiori(lines: string[], out: ParsedScreen): void {
  out.surface = "fiori";
  if (lines.some((l) => l.startsWith("NOTE SAP Companion"))) out.covered = true;
  if (!lines.some((l) => LINE.test(l))) return;
  // `PAGE <title> (#<address>)`: both may hold parentheses. The launchpad's own frame comes first.
  const page = lines.filter((l) => l.startsWith("PAGE ")).map((l) => {
    const at = l.indexOf(" (#");
    return (at >= 0 ? l.slice(5, at) : l.slice(5).replace(/ \(\)$/, "")).trim();
  });
  out.windows.push({ id: "main", title: page.find(Boolean) ?? "" });
  const address = lines.map((l) => /^PAGE .*?\((#.*)\)$/.exec(l)?.[1]).find(Boolean);
  if (address) out.address = address;
  const all: Line[] = [];
  let popup: { id: string; depth: number } | undefined;
  let button: number | undefined;
  /** The tables around the line: a row is in the nearest one. */
  const tables: { id: string; depth: number }[] = [];
  for (const l of lines) {
    const depth = /^ */.exec(l)?.[0].length ?? 0;
    if (popup && depth <= popup.depth) popup = undefined;
    if (button !== undefined && depth <= button) button = undefined;
    while ((tables.at(-1)?.depth ?? -1) >= depth) tables.pop();
    if (l.trimStart().startsWith("POPUP ") && LINE.test(l)) popup = { id: `popup${out.windows.length}`, depth };
    const x = read(l, popup?.id ?? "main", button !== undefined);
    if (!x) continue;
    if (x.c.type === "popup") out.windows.push({ id: x.c.window, title: x.c.label });
    if (x.c.type === "button") button = depth;
    if (x.c.type === "table") tables.push({ id: x.c.id, depth });
    const table = tables.at(-1)?.id;
    if (x.c.type === "row" && table && table !== x.c.id) x.c.table = table;
    all.push(x);
    out.controls.push(x.c);
  }
  const inside = (i: number): Line[] => {
    const end = all.findIndex((x, k) => k > i && x.depth <= (all[i] as Line).depth);
    return all.slice(i + 1, end < 0 ? undefined : end);
  };
  const errors: string[] = [];
  // From the inside out: a wrapper takes the value its field already has.
  for (let i = all.length - 1; i >= 0; i--) {
    const x = all[i] as Line;
    if (x.c.type !== "field" && x.c.type !== "dropdown") continue;
    const held = inside(i);
    let takes = !/\((?:read-only|disabled)\)/.test(x.states);
    if (WRAPPER.test(x.c.ui5 ?? "")) {
      const field = held.find((h) => /^(?:field|dropdown|checkbox)$/.test(h.c.type) && !WRAPPER.test(h.c.ui5 ?? ""));
      if (field) {
        x.c.value = field.c.value;
        takes &&= !/\((?:read-only|disabled)\)/.test(field.c.rest);
        if (field.c.notLoaded) x.c.notLoaded = true;
      } else {
        // Shown only: the text on screen ("Domestic Supplier (17300001)", an amount and its unit), not the raw value.
        const texts = held.filter((h) => h.c.type === "text");
        x.c.value = said(...texts.map((h) => h.c.value)) || x.c.value;
        takes = false;
        if (texts.some((h) => h.c.notLoaded)) x.c.notLoaded = true;
      }
    } else {
      // What a filter holds: its tokens, also those folded away, then what is typed and no token yet.
      const more = /\(and \d+ tokens? not shown: (.*?")(?:, \.\.\.)?\)/.exec(x.states)?.[1];
      const tokens = [...held.filter((h) => TOKEN.test(h.c.ui5 ?? "")).map((h) => h.props.text ?? ""), ...(more ? more.slice(1, -1).split('", "') : [])];
      x.c.value = [...tokens, x.c.value].filter(Boolean).join(", ");
    }
    if (x.c.notLoaded) x.c.value = "";
    x.c.rest += takes ? " (edit)" : " (read-only)";
  }
  // A popup without a title of its own shows one in its header.
  for (const [i, x] of all.entries()) {
    if (x.c.type !== "popup" || x.c.label) continue;
    const title = inside(i).find((h) => /(?:^|\.)Title$/.test(h.c.ui5 ?? ""))?.c.value;
    if (!title) continue;
    x.c.label = title;
    const w = out.windows.find((v) => v.id === x.c.window);
    if (w) w.title = title;
  }
  for (const [i, x] of all.entries()) {
    if (x.c.type === "popup") {
      const held = inside(i);
      if (!x.states.startsWith(" (error)")) continue;
      const messages = held.filter((h) => h.c.type === "text" || MESSAGE.test(h.c.ui5 ?? "")).map((h) => h.c.value);
      errors.push(`${x.c.label || "Error"}: ${said(...messages) || x.c.rest}`);
    } else if (/^(?:field|dropdown|checkbox)$/.test(x.c.type)) {
      const bad = /\(error(?:: (.*?))?\)(?= [([{]|$)/.exec(x.states);
      if (!bad) continue;
      const why = `${x.c.label || x.c.id}: ${bad[1] || "in error"}`;
      if (!errors.includes(why)) errors.push(why);
    }
  }
  // The popup in front, else the page. A popup without a title (a list of suggestions) is no other place.
  const title = out.windows.at(-1)?.title || out.windows[0]?.title;
  if (title) out.title = title;
  // Fiori has no status bar: what it says is an error dialog, a toast, a field in error.
  if (errors.length) out.errors = errors;
  if (errors.length) out.status = { type: "E", text: [...errors, out.status?.text].filter(Boolean).join(" | ") };
}

/**
 * The control an id names in a Fiori view: the whole id, else a tail of it as the driver takes it (page/look.ts idsOf): after
 * "--" or "::" ("~" for an app component's prefix), else cut at "-", ":" or "." with 4 characters or more, labels left
 * out. Several: none.
 */
export function locateFiori(controls: Control[], id: string): Control | undefined {
  const want = id.trim().replace(/^#/, "");
  if (!want) return undefined;
  const exact = controls.find((c) => c.id === want);
  if (exact) return exact;
  const squeeze = (x: string) => x.replace(/(^|-)application-[\w.]+-[\w.]+-component---/g, "$1~");
  const named = controls.filter((c) => c.id.endsWith(`--${want}`) || c.id.endsWith(`::${want}`) || (want.includes("~") && `--${squeeze(c.id)}`.endsWith(`--${want}`)));
  if (named.length) return named.length === 1 ? named[0] : undefined;
  const tail = want.replace(/^:+/, "");
  if (tail.length < 4) return undefined;
  const hits = controls.filter((c) => c.type !== "label" && c.id.endsWith(tail) && /[-:.]/.test(c.id.charAt(c.id.length - tail.length - 1)));
  return hits.length === 1 ? hits[0] : undefined;
}

/**
 * Does the id hold a part UI5 generates and numbers anew on each page load (`__input4`, `__clone1198`, `__dialog2-ok`,
 * `idToggleButton-__clone1586`)? Ids an app or Fiori elements set (`btnGo`, `SoldToParty-inner`) hold none.
 */
export const generatedId = (id: string): boolean => /(?:^|[-:.~])__[A-Za-z]+\d+(?=$|[-:.])/.test(id);

/** The launchpad app whose component a whole id is in (`application-Material-display-component---...`). */
const appOf = (id: string): string | undefined => /(?:^|-)application-([\w.]+-[\w.]+?)-component(?:-|$)/.exec(id)?.[1];

/** A label or title as it is compared: case, spaces and a count in parentheses aside ("Items (3)" is "Items (4)"; "Order 1" is not "Order 2"). */
export const labelShape = (s: string): string => s.replace(/\(\d+(?:[.,]\d+)*\)/g, "(#)").replace(/\s+/g, " ").trim().toLowerCase();

/** What a recording keeps of a Fiori control to find it again: its kind, label, UI5 class, and the popup it was in (absent: the page). */
export interface FioriTarget {
  type?: string | undefined;
  label?: string | undefined;
  ui5?: string | undefined;
  popup?: string | undefined;
}

/**
 * The one control of the recorded class (else type) and label in the window it was in (the page, or the popup of the
 * recorded title in front) and in the app on screen: what a step or a check on an id UI5 generates names now. A list
 * of suggestions (no title) in front is passed over; another popup in front is not. `filled`: the recorded popup title
 * with the replay's variables in it.
 */
export function findByClass(screen: ParsedScreen, t: FioriTarget, filled: (recorded: string) => string = (x) => x): { control: Control } | { what: string; where: string; shown?: string; hits?: number } {
  const now = screen.transaction;
  const label = t.label ?? "";
  const what = `${t.type ?? t.ui5?.replace(/^.*\./, "") ?? "control"}${label ? ` "${label}"` : ""}`;
  const kind = (c: Control) => (t.ui5 && c.ui5 ? c.ui5 === t.ui5 : c.type === t.type);
  let window: string | undefined = t.popup === undefined ? "main" : undefined;
  const front = screen.windows.filter((w) => w.id !== "main").reverse();
  if (t.popup !== undefined)
    for (const w of front) {
      if (labelShape(w.title) === labelShape(filled(t.popup))) {
        window = w.id;
        break;
      }
      if (w.title) break;
    }
  const where = window === "main" ? "on the page" : `in the popup${t.popup ? ` "${t.popup}"` : ""}`;
  if (!window) {
    const shown = front.find((w) => w.title)?.title;
    return { what, where, ...(shown ? { shown } : {}) };
  }
  const hits = screen.controls.filter((c) => c.window === window && kind(c) && labelShape(c.label) === labelShape(label) && (!appOf(c.id) || !now || appOf(c.id)?.toLowerCase() === now.toLowerCase()));
  if (hits.length === 1 && hits[0]) return { control: hits[0] };
  return { what, where, hits: hits.length };
}

/**
 * The control a replayed Fiori step acts on (SAP-51), from the screen before it: `id` (the step's, as written) or the
 * whole id of the one control of the recorded class and label; `why` when there is none to act on, said to the user.
 * An id UI5 generates names another control on each load, so the step's control is the one control of its recorded
 * class and label in the window it was in (findByClass); a step that recorded no class for it is refused. An id of the
 * app's own must still name a control of that class and label. Undefined: an id of the app's own with nothing recorded
 * to compare with, or not in view (the driver decides).
 */
export function fioriControl(screen: ParsedScreen, step: Step, id: string, filled: (recorded: string) => string = (x) => x): { id: string } | { why: string } | undefined {
  const now = screen.transaction;
  const app = appOf(id);
  if (app && now && app.toLowerCase() !== now.toLowerCase()) return { why: `${id} is in the app ${app}, and the app on screen is ${now}: nothing was sent` };
  // A row goes by its cells (rows.ts).
  if (step.row) return undefined;
  const t = step.target;
  const generated = generatedId(id);
  // Only a target read from the screen says what the control was; for an id UI5 numbers, its class too (this version on).
  if (!t?.type || (generated && !t.ui5)) {
    if (!generated) return undefined;
    return { why: `${id} is a number UI5 gives anew on each load, and the recording keeps no class and label to find the control by (recorded by an earlier version, or the control was not in view): nothing was sent. Record the step again` };
  }
  const label = t.label ?? "";
  const what = `${t.type}${label ? ` "${label}"` : ""}`;
  if (!generated) {
    const c = locateFiori(screen.controls, id);
    const kind = t.ui5 && c?.ui5 ? c.ui5 === t.ui5 : c?.type === t.type;
    if (!c || (kind && labelShape(c.label) === labelShape(label))) return undefined;
    return { why: `${id} is ${c.type}${c.label ? ` "${c.label}"` : ""} now, the recording ${what}: nothing was sent` };
  }
  const found = findByClass(screen, t, filled);
  if ("control" in found) return { id: found.control.id };
  const { where, shown, hits } = found;
  if (hits === undefined) return { why: `the step was done ${where}, and ${shown ? `the popup in front is "${shown}"` : "none is open now"} (${id} is a number UI5 gives anew on each load): nothing was sent` };
  const why = `${id} is a number UI5 gives anew on each load, so the step acts on the one ${what} ${where}`;
  if (!hits) return { why: `no ${what} ${where} now (${why}): nothing was sent` };
  return { why: `${hits} controls are ${what} ${where} (${why}): nothing was sent. Record the step on a control with an id or a label of its own` };
}

/**
 * The control a check or a capture on a Fiori control reads (SAP-51 defect R): by an id UI5 generates, the one control
 * of the class and label it recorded, in the window it was in, as a step finds its control (findByClass). `missing`:
 * there is none (a "not visible" check holds), and what was looked for; `why`: it cannot be told (a check of an earlier
 * version, without the class; several controls). Undefined: an id that is no number UI5 gives, read by the id as before.
 */
export function checkedControl(screen: ParsedScreen, c: { id?: string | undefined } & FioriTarget, filled?: (recorded: string) => string): { control: Control } | { missing: string } | { why: string } | undefined {
  const id = c.id ?? "";
  if (screen.surface !== "fiori" || !generatedId(id)) return undefined;
  const number = `${id} is a number UI5 gives anew on each load`;
  if (!c.ui5) return { why: `${number}, and the recording keeps no class to find the control by (recorded by an earlier version): record it again` };
  const found = findByClass(screen, c, filled);
  if ("control" in found) return found;
  const { what, where, shown, hits } = found;
  if (hits === undefined) return { missing: `it was ${where}, and ${shown ? `the popup in front is "${shown}"` : "none is open now"} (${number})` };
  if (!hits) return { missing: `no ${what} ${where} now (${number}: the one of that class and label is read)` };
  return { why: `${hits} controls are ${what} ${where} (${number}: the one of that class and label is read), so which one is meant cannot be told` };
}

/**
 * The handle a step on a Fiori control keeps (a person's step, SAP-234): the shortest end of its whole id after "--"
 * or "::" that names it alone among `controls` (locateFiori) and holds no number UI5 generates; else the whole id,
 * which a replay finds by class and label when it holds such a number (fioriControl).
 */
export function fioriHandle(controls: Control[], id: string): string {
  const tails: string[] = [];
  for (let i = 0; i < id.length - 2; i++) if (id.startsWith("--", i) || id.startsWith("::", i)) tails.push(id.slice(i + 2));
  for (const t of tails.sort((a, b) => a.length - b.length)) if (t && !generatedId(t) && locateFiori(controls, t)?.id === id) return t;
  return id;
}

/** A control's kind as the view reader names it, from its UI5 class alone (a step whose screens do not show the control). */
export function fioriType(ui5: string): string {
  const name = ui5.slice(ui5.lastIndexOf(".") + 1);
  if (/(?:^|[^o])Button$/.test(name) && name !== "SegmentedButton") return "button";
  if (/^(?:CheckBox|Switch)$/.test(name)) return "checkbox";
  if (name === "RadioButton") return "radio";
  if (name === "Select") return "dropdown";
  if (FIELD.test(name) || WRAPPER.test(ui5)) return "field";
  if (name === "IconTabFilter") return "tab";
  if (TEXT.test(ui5)) return "text";
  return name;
}

/** The title of the popup a Fiori control is in ("" for one without a title); undefined on the page. */
export const popupTitle = (screen: ParsedScreen, c: Control): string | undefined => (screen.surface === "fiori" && c.window !== "main" ? (screen.windows.find((w) => w.id === c.window)?.title ?? "") : undefined);

/**
 * What a check or a capture on a Fiori control keeps to be read again (SAP-51 defect R): by an id UI5 generates, the
 * control's class and the title of the popup it is in, and only when a replay finds it alone by them (checkedControl).
 * `refused`: why it cannot be kept. Nothing for an id the app set: it is read by its id, as before.
 */
export function keptByClass(screen: ParsedScreen, id: string, control: Control | undefined): { ui5?: string; popup?: string } | { refused: string } {
  if (screen.surface !== "fiori" || !generatedId(id)) return {};
  const number = `${id} is a number UI5 gives anew on each load`;
  if (!control?.ui5) return { refused: `${number}, and no control has it now, so a replay could not tell which control is meant` };
  const popup = popupTitle(screen, control);
  const kept = { ui5: control.ui5, ...(popup !== undefined ? { popup } : {}) };
  const found = findByClass(screen, { type: control.type, label: control.label, ...kept });
  if ("control" in found && found.control.id === control.id) return kept;
  if (!("control" in found) && found.hits && found.hits > 1) return { refused: `${found.hits} controls are ${found.what} ${found.where}, and ${number}: a replay could not tell them apart` };
  return { refused: `${number}, and a replay could not find it alone by its class and label` };
}
