/**
 * SAP's own help, on request only (SAP-24): sap_look with id "help:<id>" gives a field's F1 help and its technical
 * information (table, field, data element), id "help" a report's documentation where the screen offers it.
 *
 * Read as a person does it, on SAP GUI (scripting) and Web GUI: the cursor on the field, F1, the help window read;
 * its Technical Information pressed and read; then every window it opened closed again. Each of those steps is an
 * action the caller sends through the guard (`HelpSteps.step`: normalise, assess, decide), so the help runs with
 * writes off and refuses what the guard refuses; the caller sends no step rated a write, writes on or off: the help is
 * a read. Nothing else is sent: a step that does not run stops the help, and the windows it opened are closed; one
 * that cannot be closed, or that may still open, is said, never left silently.
 *
 * Everything here reads the full view (the format record/screen.ts describes), so the two surfaces share it.
 */

/** The look target: `{ field }` for "help:<id>", `{}` for "help" (a report's documentation), undefined for any other id. */
export function helpTarget(id: string | undefined): { field?: string } | undefined {
  const m = /^\s*help\s*(?::(.*))?$/is.exec(id ?? "");
  if (!m) return undefined;
  const field = (m[1] ?? "").trim().replace(/^(["'])(.*)\1$/, "$2").trim();
  return field ? { field } : {};
}

/**
 * A step that did not run as asked: why, in one line, and whether it may have reached SAP all the same (an error of the
 * act itself, or SAP still working when the wait was over). A refusal, or an error before the act, sent nothing.
 */
export interface Stopped {
  why: string;
  sent?: boolean;
}

/** What the help needs of the server: each step judged by the guard, and the screen read between them. */
export interface HelpSteps {
  /** The full view now, once SAP is done with the last step; listed values already masked. */
  full(): Promise<string>;
  /** One action through the guard: undefined when it ran, else what stopped it. */
  step(action: Record<string, unknown>): Promise<Stopped | undefined>;
  /** A pause before the next read: an HTML viewer's text comes after its window. */
  wait(ms: number): Promise<void>;
  /** The window a key goes to now, where it is not the one in front (SAP GUI: the session's active window). */
  front?(): Promise<string>;
  /**
   * SAP GUI: its windows outside the session, which scripting neither reads nor sends keys to (the Performance
   * Assistant, where F1 help goes with SAP's default setting).
   */
  outside?(): Promise<OutsideWindow[]>;
  /** Closes the Performance Assistant, as a person's click on its x: true when it is gone. Refuses any other window. */
  closeOutside?(id: string): Promise<boolean>;
}

/** A window of SAP GUI's own outside the session: the id its driver gives it, and its title. */
export interface OutsideWindow {
  id: string;
  title: string;
}

export interface HelpAnswer {
  text: string;
  /** Every window the help opened in the session is closed again (and a screen it went to, left again). */
  closed: boolean;
  /** Worth keeping for the next ask on the same screen: SAP's help was read whole and every window closed again. */
  keep: boolean;
}

/** A window of the full view: its number, id, title, and its lines (the controls of its block, indented lines too). */
export interface HelpWindow {
  n: number;
  id: string;
  title: string;
  lines: string[];
}

export function windowsOf(view: string): HelpWindow[] {
  const out: HelpWindow[] = [];
  let cur: HelpWindow | undefined;
  for (const l of view.split("\n")) {
    const m = /^WINDOW (wnd\[(\d+)\])  "(.*)"/.exec(l);
    if (m) {
      cur = { n: Number(m[2]), id: m[1] as string, title: m[3] as string, lines: [] };
      out.push(cur);
    } else if (l.startsWith("WINDOW ")) cur = undefined;
    else cur?.lines.push(l);
  }
  return out;
}

const topOf = (view: string): HelpWindow | undefined => windowsOf(view).reduce<HelpWindow | undefined>((a, w) => (!a || w.n > a.n ? w : a), undefined);

/** The window a step opened: the top window after it, when it is above the top window before it. */
export function newWindow(before: string, after: string): HelpWindow | undefined {
  const was = topOf(before)?.n ?? 0;
  const now = topOf(after);
  return now && now.n > was ? now : undefined;
}

/** A control line: id, kind, and the rest. */
function parts(line: string): { id: string; kind: string; rest: string } | undefined {
  if (line.startsWith(" ")) return undefined;
  const [id = "", kind = "", ...more] = line.split("  ");
  return id && kind && !/\s/.test(kind) ? { id, kind, rest: more.join("  ") } : undefined;
}

const unescape = (s: string) => s.replace(/\\n/g, "\n").replace(/\\(.)/g, "$1");
const greyed = (rest: string) => /\(greyed out\b/.test(rest);
/** A key in parentheses, as the views write a button's shortcut: "(F12)", "(Shift+F3)", "(Ctrl+S)", "(Escape)", "(Enter)". */
const MOD = String.raw`(?:Ctrl|Control|Strg|Shift|Umsch|Alt|Cmd)\s*\+\s*`;
const KEY = new RegExp(String.raw`\(\s*(?:(?:${MOD})*(?:F\d{1,2}|Enter|Escape|Esc)|(?:${MOD})+[A-Z0-9])\s*\)`, "gi");
/**
 * A button's name as a person reads it: without its shortcut and the view's notes (greyed out, behind More); a tooltip
 * that says more stays ("Close  (Period close)"), as record/replay.ts shownName reads it.
 */
const nameOf = (rest: string) =>
  rest
    .split("  ")
    .filter((p) => !/^\((?:greyed out\b.*|behind .*)\)$/.test(p.trim()))
    .join("  ")
    .replace(KEY, " ")
    .replace(/\(\s*\)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
/** The key a button's line names: "F12" for "Cancel   (F12)". */
const keyOf = (rest: string) => [...rest.matchAll(/\(\s*((?:(?:Ctrl|Control|Strg|Shift|Umsch|Alt|Cmd)\s*\+\s*)*(?:F\d{1,2}|Enter|Escape|Esc))\s*\)/gi)].at(-1)?.[1]?.toUpperCase();
/** A field line's label and value. */
const fieldOf = (rest: string) => {
  const m = /^(.*?) ?= "((?:[^"\\]|\\.)*)"/.exec(rest);
  return m ? { label: (m[1] ?? "").trim(), value: unescape(m[2] ?? "") } : undefined;
};
/** A toolbar line's buttons: `Help on Help {HELP}, Technical Information {TECHINFO} (greyed out)`. */
const toolbarButtons = (rest: string) => [...rest.matchAll(/(?:^|, )(.+?) \{([^}]+)\}((?: \((?:menu|also a menu|greyed out)\))*)/g)].map((m) => ({ text: (m[1] ?? "").trim(), id: m[2] as string, grey: /greyed out/.test(m[3] ?? "") }));

/** How much help text an answer holds: a field's documentation fits (most run 300 to 1,500 characters). */
export const HELP_TEXT = 1500;
const CUT = "(cut: the help text goes on)";

/**
 * The text a help window shows: an HTML viewer's text (Web GUI reads it; SAP GUI scripting cannot, `unread`), labels
 * (one line per row of a classic list), a text editor's lines, the values of its fields. Buttons, toolbars and the
 * view's own notes are left out. At most HELP_TEXT characters, cut with a line that says so.
 */
export function helpText(w: HelpWindow, max = HELP_TEXT): { lines: string[]; unread: boolean } {
  const out: string[] = [];
  let unread = false;
  let viewer = false;
  let editor = false;
  let row: string | undefined;
  const push = (t: string, at?: string) => {
    const s = t.replace(/[ \t]+/g, " ").trim();
    if (!s) return;
    if (at !== undefined && at === row && out.length) out[out.length - 1] += ` ${s}`;
    else if (out.at(-1) !== s) out.push(s);
    row = at;
  };
  for (const l of w.lines) {
    if (l.startsWith("  ")) {
      // The viewer's text; its last line may say how much is left: that is for a read by its id, which is gone with the window.
      if (viewer && !/^\.\.\. \d+ more characters of text/.test(l.trim())) push(l);
      // A long text editor's lines (Web GUI): "  line 3: text".
      else if (editor) push(/^\s*line \d+: (.*)$/.exec(l)?.[1] ?? "");
      continue;
    }
    viewer = false;
    editor = false;
    const p = parts(l);
    if (!p) continue;
    if (p.kind === "html-viewer") {
      viewer = true;
      if (/cannot be read/.test(p.rest)) unread = true;
    } else if (p.kind === "label") {
      if (!p.rest.startsWith('icon "')) push(p.rest, /lbl\[\d+,(\d+)\]$/.exec(p.id)?.[1]);
    } else if (p.kind === "field") {
      const f = fieldOf(p.rest);
      if (f?.value) push(f.label ? `${f.label}: ${f.value}` : f.value);
    } else if (p.kind === "text-editor") {
      // `"Line one\nLine two"`, `"..."  (read-only)` (Web GUI), or `120 lines` with the lines under it.
      const m = /^"(.*)"$/s.exec(p.rest.replace(/\s+\(read-only\)$/, ""));
      if (m) for (const t of unescape(m[1] ?? "").split("\n")) push(t);
      else editor = /^\d+ lines\b/.test(p.rest);
    }
  }
  const kept: string[] = [];
  let left = max;
  for (const t of out) {
    if (t.length > left) {
      if (left > 40) kept.push(`${t.slice(0, left)}...`);
      kept.push(CUT);
      break;
    }
    kept.push(t);
    left -= t.length;
  }
  return { lines: kept, unread };
}

/** The technical information window's fields that have a value, once each: "Table Name: VBAK; Field Name: AUART". */
export function techFields(w: HelpWindow): string {
  const seen = new Set<string>();
  for (const l of w.lines) {
    const p = parts(l);
    const f = p?.kind === "field" ? fieldOf(p.rest) : undefined;
    if (f?.label && f.value.trim()) seen.add(`${f.label}: ${f.value.trim()}`);
  }
  return [...seen].join("; ");
}

/** "Technical Information" in the languages the guard reads (core/words.ts SAFE_LANGUAGES). */
const TECH = /^(?:technical info(?:rmation)?|technische info(?:rmation(?:en)?)?|informations? techniques?|info(?:rmation)? technique|informaci[oó]n t[eé]cnica|info t[eé]cnica)$/i;
/** Buttons that only close a window, as record/replay.ts closingButton reads them: never one whose tooltip says more ("Close  (Period close)"). */
const CLOSES = /^(?:cancel|close(?: window)?|abbrechen|(?:fenster )?schlie(?:ß|ss)en|annuler|fermer(?: la fenêtre)?|cancelar|cerrar(?: (?:la )?ventana)?)$/i;
/** A window's Continue (its Enter): the way out of a help window with F12 off. */
const CONTINUES = /^(?:continue|ok|weiter|continuer|continuar)$/i;
/** The documentation button of a report's selection screen. */
const DOCUMENTATION = /^(?:(?:program )?documentation|(?:programm)?dokumentation|documentation(?: du programme)?|documentaci[oó]n(?: del programa)?)$/i;

type Step = Record<string, unknown>;

/** The Technical Information of a help window: a button, a link of its HTML viewer, or a button of its toolbar. */
export function techButton(w: HelpWindow): Step | undefined {
  for (const l of w.lines) {
    const p = parts(l);
    if (!p) continue;
    if ((p.kind === "button" || p.kind === "link") && !greyed(p.rest) && TECH.test(nameOf(p.rest))) return { do: "press", id: p.id };
    if (p.kind === "toolbar") {
      const b = toolbarButtons(p.rest).find((x) => !x.grey && TECH.test(nameOf(x.text)));
      if (b) return { do: "toolbar", id: p.id, button: b.id };
    }
  }
  return undefined;
}

/**
 * The ways to close a window the help opened, in order: a button of it that only closes it (Cancel, Close), by its id,
 * never one in its body, where a question's answers are; then F12 (SAP GUI sends it to the window in front, Web GUI
 * presses that window's Cancel or the x in its title); then its Continue, for a window that has F12 off. Web GUI's x
 * itself is not pressed: F12 is that x, and the guard reads the x's name as "close" with more words.
 */
export function closeSteps(w: HelpWindow): Step[] {
  const buttons: Step[] = [];
  const continues: Step[] = [];
  for (const l of w.lines) {
    const p = parts(l);
    if (!p || greyed(p.rest) || p.id.includes("/usr/") || p.id === `${w.id}/close`) continue;
    if (p.kind === "button") {
      const name = nameOf(p.rest);
      const key = keyOf(p.rest);
      if (CLOSES.test(name) || (/\/btn\[12\]$/.test(p.id) && (key === "F12" || key === "ESCAPE" || key === "ESC"))) buttons.push({ do: "press", id: p.id });
      else if (/\/btn\[0\]$/.test(p.id) && CONTINUES.test(name)) continues.push({ do: "press", id: p.id });
    } else if (p.kind === "toolbar") {
      for (const b of toolbarButtons(p.rest)) if (!b.grey && CLOSES.test(nameOf(b.text))) buttons.push({ do: "toolbar", id: p.id, button: b.id });
    }
  }
  return [...buttons, { do: "key", key: "F12" }, ...continues];
}

/** The documentation button of the screen: in the main window's application toolbar, named documentation. */
export function docButton(view: string): Step | undefined {
  const main = windowsOf(view).find((w) => w.n === 0);
  for (const l of main?.lines ?? []) {
    const p = parts(l);
    if (p?.kind === "button" && /^wnd\[0\]\/tbar\[1\]\/btn\[\d+\]$/.test(p.id) && !greyed(p.rest) && DOCUMENTATION.test(nameOf(p.rest))) return { do: "press", id: p.id };
  }
  return undefined;
}

/**
 * The control `id` names in the full view (its whole id, or the end of one): whole id, kind and label. Undefined when it
 * names none, or several (a short id in two windows): the driver decides which it acts on, not this.
 */
export function controlOf(view: string, id: string): { id: string; kind: string; label: string } | undefined {
  const found: { id: string; kind: string; label: string }[] = [];
  for (const l of view.split("\n")) {
    const p = parts(l);
    if (!p || (p.id !== id && !p.id.endsWith(`/${id}`))) continue;
    const c = { id: p.id, kind: p.kind, label: (p.kind === "field" ? fieldOf(p.rest)?.label : nameOf(p.rest.split("  (")[0] ?? "")) ?? "" };
    if (p.id === id) return c;
    found.push(c);
  }
  return found.length === 1 ? found[0] : undefined;
}

/** Controls whose F1 help is the same whatever the cursor: not a grid's, a table's or a tree's, which is the cell's. */
const KEPT_KINDS = new Set(["field", "dropdown", "checkbox", "radio", "label", "button", "text-editor"]);

/**
 * The control a field's help may be kept for: one control of the main window, of a kind whose help is its own. Not a
 * popup's: SAP's generic popups give different fields the same ids.
 */
export function keptControl(view: string, id: string): string | undefined {
  const c = controlOf(view, id);
  return c && c.id.startsWith("wnd[0]/") && KEPT_KINDS.has(c.kind) ? c.id : undefined;
}

/** The control a field help is about, as the view names it: `wnd[0]/usr/ctxtVBAK-AUART "Order Type"`. */
function named(view: string, id: string): string {
  const c = controlOf(view, id);
  return !c ? id : c.label ? `${c.id} "${c.label}"` : c.id;
}

const statusOf = (view: string): string => {
  const s = /^(?:wnd\[0\]\/)?sbar {2}status {2}(.+)$/m.exec(view)?.[1];
  return s ? ` Status bar: ${s}` : "";
};
/** The view's header line (a driver's note may come before it). */
const headOf = (view: string) => /^TRANSACTION .*$/m.exec(view)?.[0] ?? view.split("\n")[0] ?? "";
const transactionOf = (view: string) => /^TRANSACTION (\S+)/m.exec(view)?.[1] ?? "This screen";
const mainTitle = (view: string) => windowsOf(view).find((w) => w.n === 0)?.title ?? "";
/** `wnd[1] "Performance Assistant"`. */
const windowName = (w: HelpWindow) => `${w.id} "${w.title}"`;
const stepName = (s: Step) => (s.do === "key" ? `key ${String(s.key)}` : String(s.button ?? s.id));

/** Polls for a viewer's text that comes after its window: about 2 s at most. */
const VIEWER_POLLS = 8;
const VIEWER_POLL_MS = 250;

/** The window `pick` finds in the view, read once its HTML viewer shows its text; undefined when there is none. */
async function readWindow(io: HelpSteps, pick: (view: string) => HelpWindow | undefined, first?: string): Promise<{ view: string; win: HelpWindow } | undefined> {
  let view = first ?? (await io.full());
  let win = pick(view);
  for (let i = 0; win && i < VIEWER_POLLS; i++) {
    const t = helpText(win);
    if (t.lines.length || t.unread || !win.lines.some((l) => parts(l)?.kind === "html-viewer")) break;
    await io.wait(VIEWER_POLL_MS);
    view = await io.full();
    win = pick(view);
  }
  return win ? { view, win } : undefined;
}

/** The window a step opened (above the top window of `before`), read once its text came. */
const opened = (io: HelpSteps, before: string) => readWindow(io, (v) => newWindow(before, v));
/** Did the window give text: some read, or text said to be unreadable (SAP GUI's HTML)? An empty answer may be one read too early. */
const gaveText = (t: { lines: string[]; unread: boolean }) => t.lines.length > 0 || t.unread;

/** Why a key would not reach window `id` now (SAP GUI sends it to the session's active window, which may be another), or undefined. */
async function keyElsewhere(io: HelpSteps, id: string): Promise<string | undefined> {
  if (!io.front) return undefined;
  const front = await io.front().catch(() => undefined);
  return front === id ? undefined : `keys go to ${front ?? "a window the server could not read"}, not to ${id}`;
}

/**
 * Closes window `w` (closeSteps, each through the guard), until a window below it is the top one again; `view` is the
 * last read. F12 goes only while `w` is still in front, read right before it, and gets keys: sent to another window it
 * would cancel that one. A step that opens another window ends it: that one is the caller's to name, not one to close blindly.
 */
async function close(io: HelpSteps, w: HelpWindow): Promise<{ closed: true; view: string } | { closed: false; why: string }> {
  let why = "nothing closes it";
  let last: Step | undefined;
  for (const s of closeSteps(w)) {
    // Each step only while `w` is the window in front: another one there (a popup SAP showed in its place, or above it)
    // is not the help's to press buttons on.
    const view = await io.full();
    const top = topOf(view);
    if (!top || top.n < w.n) return { closed: true, view };
    if (top.n !== w.n || top.title !== w.title) return { closed: false, why: `${last ? `${stepName(last)} left` : "SAP shows"} ${windowName(top)} in front` };
    const off = s.do === "key" ? await keyElsewhere(io, w.id) : undefined;
    if (off) {
      why = `${stepName(s)} not sent: ${off}`;
      continue;
    }
    const stopped = await io.step(s);
    last = s;
    why = stopped?.why ?? `${stepName(s)} left it open`;
  }
  const view = await io.full();
  const top = topOf(view);
  if (!top || top.n < w.n) return { closed: true, view };
  return { closed: false, why: top.n !== w.n || top.title !== w.title ? `${last ? stepName(last) : "it"} left ${windowName(top)} in front` : why };
}

/** The main window is not as it was before the help: a step went to it. Said with the screen, never as a help answer. */
const mainMoved = (before: string, now: string) => headOf(now) !== headOf(before) || mainTitle(now) !== mainTitle(before);
const movedText = (before: string, now: string) =>
  `NOT AS BEFORE: the main window ${mainTitle(now) !== mainTitle(before) ? `shows "${mainTitle(now)}" now, not "${mainTitle(before)}"` : `is on another screen now (${headOf(now)})`}. Look at the screen before anything else.`;

const notClosed = (w: HelpWindow, why: string) => `NOT CLOSED: ${windowName(w)} is still open (${why}). Close it before anything else.`;
/** A step that may have reached SAP and opened nothing yet: what it opens may still come. */
const mayOpen = (what: string, why: string) => `${what} did not finish: ${why}. A window may still open: look at the screen before anything else.`;

/**
 * The Performance Assistant's title (SAP keeps the English name in its other languages): the one window outside the
 * session the help closes. Its x raises the window's close event, which the ABAP program that owns it handles: of the
 * Performance Assistant that is SAP's help, which writes nothing; of any other window, the application's code, outside
 * the guard. The host checks the title too (ps/host-lib.ps1 SapUiAmodal.Close).
 */
const ASSISTANT = /\bperformance[ -]?assist(?:ant|ent)\b/i;
/** Polls for a window outside the session after the step: SAP GUI draws it a moment after the step's roundtrip. */
const OUTSIDE_POLLS = 4;
const OUTSIDE_POLL_MS = 250;
/**
 * What to do when SAP GUI shows help outside the session (live, M5 checks 2026-12-25: SAP's default F1 setting). "in
 * Modal Dialog Box" brings F1 into the session, but its text is HTML there too: a field's technical information is all
 * scripting reads, and of a report's documentation nothing. Web GUI reads both.
 */
const OUTSIDE_WHAT = {
  help: `With Help > Settings > F1 Help "in Modal Dialog Box", SAP GUI reads only the field's technical information; a Web GUI session reads the help text.`,
  text: "A Web GUI session reads the documentation.",
};

/** SAP GUI's windows outside the session now, undefined where the surface has none or they cannot be read. */
const outsideNow = (io: HelpSteps) => io.outside?.().catch(() => undefined) ?? Promise.resolve(undefined);

/** What SAP GUI shows outside the session after a help step; `left`: new windows there that are not the help's. */
type Outside = ({ opened: OutsideWindow; closed: boolean } | { there: OutsideWindow } | {}) & { left: OutsideWindow[] };

/**
 * Where a step that opened no window in the session showed SAP's help: in a window of SAP GUI's outside it (the
 * Performance Assistant). One that came after the step is the help's own and is closed again (closeOutside, a person's
 * x); one open before it (the person's, which SAP GUI shows the help in again) is named and left as it is. Any other
 * window that came meanwhile (the application's own, or another session's) is named and left open. Undefined when
 * nothing outside tells: no such window, or a surface without windows outside (`before` undefined).
 */
async function outsideShown(io: HelpSteps, before: OutsideWindow[] | undefined): Promise<Outside | undefined> {
  if (!before) return undefined;
  const had = new Set(before.map((w) => w.id));
  const help = (w: OutsideWindow) => !had.has(w.id) && ASSISTANT.test(w.title);
  let now = await outsideNow(io);
  for (let i = 0; now && !now.some(help) && i < OUTSIDE_POLLS; i++) {
    await io.wait(OUTSIDE_POLL_MS);
    now = await outsideNow(io);
  }
  const left = (now ?? []).filter((w) => !had.has(w.id) && !ASSISTANT.test(w.title));
  const mine = (now ?? []).filter(help);
  if (mine.length) {
    let closed = true;
    for (const w of mine) if (!(await io.closeOutside?.(w.id).catch(() => false))) closed = false;
    return { opened: mine[0] as OutsideWindow, closed, left };
  }
  const there = (now ?? before).find((w) => ASSISTANT.test(w.title));
  return there ? { there, left } : left.length ? { left } : undefined;
}

/** New windows outside the session that are not the Performance Assistant: named, never closed. */
const leftOpen = (ws: OutsideWindow[]) =>
  `SAP GUI opened ${ws.map((w) => (w.title ? `"${w.title}"` : "a window with no title")).join(", ")} outside this session meanwhile, which SAP GUI scripting cannot read: not the Performance Assistant, so left open.`;

/** The answer for a step whose help SAP GUI showed outside the session (outsideShown), after `what` ("F1 on ..."). */
function outsideText(found: Outside, what: string, shown: "help" | "text", none: string): string {
  const left = found.left.length ? ` ${leftOpen(found.left)}` : "";
  if ("there" in found)
    return `${none} SAP GUI shows "${found.there.title}" outside it, which SAP GUI scripting cannot read: ${shown === "help" ? "F1 help" : "SAP's help"} goes there while Help > Settings > F1 Help is "in Performance Assistant". ${OUTSIDE_WHAT[shown]}${left}`;
  if (!("opened" in found)) return `${none}${left}`;
  const state = found.closed ? "closed again" : "still open on the user's screen: it did not close";
  return `${what} showed its ${shown} in SAP GUI's "${found.opened.title}", a window outside this session that SAP GUI scripting cannot read (${state}). ${OUTSIDE_WHAT[shown]}${left}`;
}

/** A field's F1 help: the help window's text and its technical information, every window it opened closed again. */
export async function fieldHelp(io: HelpSteps, id: string): Promise<HelpAnswer> {
  const before = await io.full();
  const name = named(before, id);
  const focus = await io.step({ do: "focus", id });
  if (focus) return { text: `No F1 help of ${name}: ${focus.why}`, closed: !focus.sent, keep: false };
  // F1 goes where keys go: not to the field's window, it would show another window's help as this field's.
  const at = /^wnd\[\d+\]/.exec(controlOf(before, id)?.id ?? "")?.[0];
  const off = at ? await keyElsewhere(io, at) : undefined;
  if (off) return { text: `No F1 help of ${name}: F1 not sent: ${off}.`, closed: true, keep: false };
  // SAP GUI's windows outside the session before F1: only one that comes after it is the help's own to close.
  const outside = await outsideNow(io);
  const f1 = await io.step({ do: "key", key: "F1" });
  // A refused F1 sent nothing; one whose act failed may have reached SAP: what it opened is read and closed as usual.
  const help = f1 && !f1.sent ? undefined : await opened(io, before);
  if (!help) {
    if (f1) return f1.sent ? { text: mayOpen(`F1 on ${name}`, f1.why), closed: false, keep: false } : { text: `No F1 help of ${name}: ${f1.why}`, closed: true, keep: false };
    const now = await io.full();
    // A field whose help is a screen of its own (its POH module calls one): not pressed away blindly, said with the screen.
    if (mainMoved(before, now)) return { text: `F1 on ${name} led to another screen, "${mainTitle(now)}". Look at it before anything else.`, closed: false, keep: false };
    const none = `F1 on ${name} showed no help window in this session.${statusOf(now)}`;
    // SAP GUI with SAP's default F1 setting: the help is in the Performance Assistant, outside the session.
    const shown = await outsideShown(io, outside);
    return { text: shown ? outsideText(shown, `F1 on ${name}`, "help", none) : none, closed: true, keep: false };
  }
  const doc = helpText(help.win);
  const out = [...doc.lines];
  if (doc.unread) out.push("(Its text is HTML, which SAP GUI scripting cannot read.)");
  else if (!out.length) out.push("(The help window shows no text.)");
  const tech = techButton(help.win);
  let whole = gaveText(doc);
  if (tech) {
    const stopped = await io.step(tech);
    const info = stopped && !stopped.sent ? undefined : await opened(io, help.view);
    if (!info) {
      whole = false;
      out.push(!stopped ? "(Technical Information opened no window.)" : stopped.sent ? `(Technical Information did not finish: ${stopped.why})` : `(Technical Information was not pressed: ${stopped.why})`);
    } else {
      const fields = techFields(info.win);
      if (fields) out.push(`Technical information: ${fields}`);
      else {
        whole = false;
        out.push("(Its Technical Information window shows no field.)");
      }
      const c = await close(io, info.win);
      // The help window is not closed while the window above it is open: its F12 or Continue would go to that one.
      if (!c.closed) return { text: [`F1 help of ${name}:`, ...out, notClosed(info.win, c.why)].join("\n"), closed: false, keep: false };
    }
  } else {
    // Not found (no such button, or one named otherwise): said, and not kept.
    whole = false;
    out.push("(No Technical Information button found in the help window.)");
  }
  const c = await close(io, help.win);
  if (!c.closed) return { text: [`F1 help of ${name}:`, ...out, notClosed(help.win, c.why)].join("\n"), closed: false, keep: false };
  if (mainMoved(before, c.view)) return { text: [`F1 help of ${name}:`, ...out, movedText(before, c.view)].join("\n"), closed: false, keep: false };
  return { text: [`F1 help of ${name} (SAP's help window, closed again):`, ...out].join("\n"), closed: true, keep: whole };
}

/**
 * A report's documentation, where the screen offers it: the documentation button of its selection screen.
 * SAP shows it in a window (read, then closed) or on a screen of its own (read, then Back, and the screen must be the one
 * before). A screen without one: said, and nothing sent.
 */
export async function screenHelp(io: HelpSteps): Promise<HelpAnswer> {
  const before = await io.full();
  const tcode = transactionOf(before);
  const button = docButton(before);
  if (!button) return { text: `${tcode} has no documentation button on this screen (SAP offers one on a report's selection screen). A field's F1 help: id "help:<field id>".`, closed: true, keep: false };
  const outside = await outsideNow(io);
  const stopped = await io.step(button);
  if (stopped && !stopped.sent) return { text: `No documentation of ${tcode}: ${stopped.why}`, closed: true, keep: false };
  const doc = await opened(io, before);
  if (doc) {
    const t = helpText(doc.win);
    const lines = t.lines.length ? t.lines : [t.unread ? "(Its text is HTML, which SAP GUI scripting cannot read.)" : "(The window shows no text.)"];
    const c = await close(io, doc.win);
    if (!c.closed) return { text: [`Documentation of ${tcode}:`, ...lines, notClosed(doc.win, c.why)].join("\n"), closed: false, keep: false };
    if (mainMoved(before, c.view)) return { text: [`Documentation of ${tcode}:`, ...lines, movedText(before, c.view)].join("\n"), closed: false, keep: false };
    return { text: [`Documentation of ${tcode} (SAP's window, closed again):`, ...lines].join("\n"), closed: true, keep: gaveText(t) };
  }
  const now = await io.full();
  const moved = mainMoved(before, now);
  if (stopped && !moved) return { text: mayOpen(`The documentation button of ${tcode}`, stopped.why), closed: false, keep: false };
  if (!moved) {
    const none = `The documentation button of ${tcode} opened nothing in this session.${statusOf(now)}`;
    const shown = await outsideShown(io, outside);
    return { text: shown ? outsideText(shown, `The documentation button of ${tcode}`, "text", none) : none, closed: true, keep: false };
  }
  // A screen of its own: read once its text came, then Back.
  const page = await readWindow(io, (v) => windowsOf(v).find((w) => w.n === 0), now);
  const t = page ? helpText(page.win) : { lines: [], unread: false };
  const lines = t.lines.length ? t.lines : [t.unread ? "(Its text is HTML, which SAP GUI scripting cannot read.)" : "(The screen shows no text.)"];
  const back = await io.step({ do: "key", key: "F3" });
  const after = await io.full();
  if (back || mainMoved(before, after))
    return { text: [`Documentation of ${tcode}:`, ...lines, `NOT BACK: ${back ? `Back did not run (${back.why})` : `Back led to "${mainTitle(after)}", not to "${mainTitle(before)}"`}. Look at the screen before anything else.`].join("\n"), closed: false, keep: false };
  return { text: [`Documentation of ${tcode} (SAP's screen, left again with Back):`, ...lines].join("\n"), closed: true, keep: gaveText(t) };
}
