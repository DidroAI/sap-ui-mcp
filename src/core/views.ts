/**
 * The views each session's agent was given last, and what to answer after an
 * action: the whole view, or only what changed.
 *
 * The whole view goes out on a new transaction, screen or window, and when
 * the changes are not much shorter than the view. A popup that opened and
 * closed leads back to the screen below it, which the agent saw before the
 * popup: the changes are then counted from that view, and the header says so.
 */
import { diagColumns, diffViews, isFioriView, LISTED, popupOver, sameScreen } from "./diff.js";

export type ViewMode = "diff" | "full";

/** `SAP_VIEW=full` answers every action with the whole screen; the default answers with the changes when that is shorter. */
export function viewModeFromEnv(env: Record<string, string | undefined>): ViewMode {
  const v = (env.SAP_VIEW ?? "").trim().toLowerCase();
  if (v && v !== "diff" && v !== "full") throw new Error(`SAP_VIEW must be diff or full, not "${env.SAP_VIEW}"`);
  return v === "full" ? "full" : "diff";
}

/** Lines of a Fiori view that are no control of the page: kept when the page behind a popup is left out. */
const FIORI_KEEP = /^(FIORI|PAGE|DRAFT|TOAST|SCROLL|NOTE|PANEL|NUMBERS)\b/;

/**
 * A Fiori view with a popup open, for an action's answer: the popup whole, the page behind it as one line
 * (live 2026-11-23: a value help answer of 9.7 KB, a link's popover 4.4 KB, mostly the page behind them).
 * The view itself is unchanged when there is no popup or little behind it.
 */
export function fioriPopupFirst(view: string): string {
  if (!isFioriView(view)) return view;
  const lines = view.split("\n");
  if (!lines.some((l) => l.startsWith("POPUP "))) return view;
  const out: string[] = [];
  let behind = 0;
  let inPopup = false;
  let at = -1;
  for (const l of lines) {
    if (l.startsWith("POPUP ")) inPopup = true;
    else if (!l.startsWith(" ")) inPopup = false;
    if (inPopup || FIORI_KEEP.test(l)) {
      out.push(l);
      continue;
    }
    if (at < 0) at = out.length;
    behind++;
  }
  if (behind < 8 || at < 0) return view;
  out.splice(at, 0, `(the page behind the popup: ${behind} lines, not repeated here; close the popup to work on it)`);
  return out.join("\n");
}

/** The first line of an action's answer that gives the screen whole: nothing of it is left to look at. */
export const WHOLE_SCREEN = "This is the whole screen.";

/** A diff longer than this share of the view is not worth it: the whole view is clearer. */
const WORTH_IT = 0.6;
/** How many earlier views of a session are kept to diff against. */
const KEPT = 3;

/** A view the agent was given: as given (`view`), as the driver read it (`complete`), and whether it was the full view. */
interface Given {
  view: string;
  complete: string;
  /** sap_look full: the agent holds every column, the compact view is only the basis of the next diff. */
  full?: boolean;
}

/** The actions that enter a value in the control of their id. */
const ENTRY = new Set(["set", "check", "combo"]);

export class Views {
  private bySession = new Map<string, Given[]>();
  /** Per session: the long hints given on the screen it is on (`hintsOnce`). */
  private hints = new Map<string, HintMemory>();
  /**
   * Per session: the ids the agent entered values in since the view it got last, or null once it did something else
   * than enter values and press Enter (a press, a scroll): what SAP changed then is not told apart (diff.ts `entered`).
   * `pending`: the ids entered that no Enter has sent to SAP yet; they stay entered past the next view, else a value
   * set in one call and formatted by SAP on the Enter of the next (a date, an amount) read as SAP's. `acted`: an
   * action ran since the view; a look alone marks nothing.
   */
  private since = new Map<string, { ids: string[]; pending: string[]; acted: boolean } | null>();

  /**
   * `shorten` false gives every view with its hints whole, as the CLI needs: it saves the screen to a file the
   * agent opens only when it needs it, so a hint is not known to have been read.
   */
  constructor(
    readonly mode: ViewMode = "diff",
    private readonly shorten = true,
  ) {}

  /**
   * An action ran on the session: a value entered (set, check, combo on an id) or Enter keeps the next diff telling
   * apart what SAP set by itself; anything else stops it until the next view.
   */
  ran(session: string, action: { do: string; id?: unknown; key?: unknown; value?: unknown }): void {
    const now = this.since.get(session);
    if (now === null) return;
    const { ids, pending } = now ?? { ids: [], pending: [] };
    if (ENTRY.has(action.do) && typeof action.id === "string" && action.id) this.since.set(session, { ids: [...ids, action.id], pending: [...pending, action.id], acted: true });
    else if (action.do === "key" && (action.key === 0 || action.key === "Enter")) this.since.set(session, { ids, pending: [], acted: true });
    else this.since.set(session, null);
  }

  /** The ids entered since the last view, when only entries and Enter ran since (`since`). */
  private enteredSince(session: string): string[] | undefined {
    const now = this.since.get(session);
    return now?.acted ? now.ids : undefined;
  }

  /** The agent was given this (compact) view of the session; `complete`: the view before its hints. */
  remember(session: string, view: string, complete = view, full = false): void {
    // Entries no Enter has sent yet are still the agent's in the view after that Enter.
    const pending = this.since.get(session)?.pending ?? [];
    if (pending.length) this.since.set(session, { ids: pending, pending, acted: false });
    else this.since.delete(session);
    const kept = (this.bySession.get(session) ?? []).filter((v) => !sameScreen(v.view, view));
    kept.push({ view, complete, ...(full ? { full } : {}) });
    this.bySession.set(session, kept.slice(-KEPT));
  }

  /**
   * The agent was given the full view (sap_look full): `compact` is the basis of the next diff, and the hints
   * start over, since what the agent holds is the full view's (DIAG lists every column there).
   */
  shownFull(session: string, compact: string): void {
    this.hints.delete(session);
    this.remember(session, compact, compact, true);
  }

  /** The view the agent got last, if any. */
  last(session: string): string | undefined {
    return this.bySession.get(session)?.at(-1)?.view;
  }

  /**
   * The view the agent got last as the driver read it, before its hints: a line said "as listed before" (the
   * standard toolbar) still names its buttons there, for what reads a label off it (server.ts labelOn).
   */
  lastComplete(session: string): string | undefined {
    return this.bySession.get(session)?.at(-1)?.complete;
  }

  /** Is `view` (as the driver reads it) the one the agent was given last? */
  unchanged(session: string, view: string): boolean {
    return this.bySession.get(session)?.at(-1)?.complete === view;
  }

  forget(session: string): void {
    this.bySession.delete(session);
    this.hints.delete(session);
    this.since.delete(session);
  }

  /**
   * What to answer with for `view`: the changes since the agent's last view
   * of this screen when that is clearly shorter, else the view. Either way
   * the view is remembered as given.
   */
  present(session: string, view: string, whole = false): string {
    return this.given(session, view, whole).text;
  }

  /**
   * `present`, for an action's answer: the whole view starts with WHOLE_SCREEN. Agents looked again after most
   * actions, for a screen the answer had already given them whole (bench 2026-12-04: 789 looks, 45% with nothing new).
   */
  acted(session: string, view: string, whole = false): string {
    const g = this.given(session, view, whole);
    return g.whole ? `${WHOLE_SCREEN}\n${g.text}` : g.text;
  }

  /** What `present` answers, and whether that is the whole view (not a diff, nor a popup without the page behind it). */
  private given(session: string, view: string, whole: boolean): { text: string; whole: boolean } {
    // Said once per screen, in what the agent is given: a batch reads the screen several times, and a hint
    // used up by a read the agent never saw came out short the first time (live 2026-11-23).
    let memory = this.hints.get(session);
    if (!memory) this.hints.set(session, (memory = { screen: "", seen: new Set(), chrome: new Map() }));
    const complete = view;
    // A whole view asked for (sap_look, full, SAP_VIEW=full) keeps DIAG's menu, keys, toolbar and columns whole:
    // they are counted as given, and only an action's answer says them as listed before.
    if (this.shorten) view = hintsOnce(view, memory, !whole && this.mode === "diff");
    const kept = this.bySession.get(session) ?? [];
    let answer = view;
    // A diff counted from the view after a full one: the compact view did not go out whole, so the agent still holds
    // the full view's columns. Said so for the next answer too, until the view goes out whole.
    let carried = false;
    // What the agent entered since its last view (`ran`): only when that view is the one the diff counts from.
    const entered = kept.length && sameScreen((kept[kept.length - 1] as Given).view, view) ? (this.enteredSince(session)) : undefined;
    if (!whole && this.mode === "diff") {
      for (let i = kept.length - 1; i >= 0; i--) {
        const prev = kept[i] as Given;
        if (!sameScreen(prev.view, view)) {
          // Popups that opened over this screen and closed again: the screen below never left.
          if (popupOver(prev.view, view)) continue;
          break;
        }
        // The popups that closed since: the top window of each view given after this screen.
        const closed = [...new Set(kept.slice(i + 1).map((v) => v.view.split("\n").filter((l) => l.startsWith("WINDOW ") || l.startsWith("POPUP ")).at(-1) ?? "").filter(Boolean))];
        // DIAG's menu, keys, toolbar and columns compare as the driver read them, on both sides; columns said "as
        // listed before" of the other surfaces compare as the legend they stand for: else the diff printed the
        // whole old legend as removed (VA02, ME21N, FB50, live 2026-11-25) and came out longer than the view.
        const before = diagWhole(prev.view, prev.complete);
        const d = diffViews(before, legendsOf(before, diagWhole(view, complete)), "", closed, { wholeHeads: prev.full === true, ...(entered ? { entered } : {}) });
        // Weighed against the whole view, before its hints (shortening it must not turn a short diff into a
        // whole view), and shorter than the view that would go out instead.
        // A Fiori page where most lines changed (a section tab, a scroll): the page whole, not a diff longer to read
        // than the page (bench 2026-12-07: 0.42 looks a run followed a diff).
        const most = isFioriView(view) && d.total !== undefined && d.changed * 2 > d.total;
        if (!most && d.text.length <= complete.length * WORTH_IT && d.text.length < view.length) {
          answer = d.text;
          carried = prev.full === true;
        }
        break;
      }
      if (answer === view) {
        // The launchpad's shell bar, as the agent was given it on the view before: said once (3.6% of what Fiori
        // answers held, bench 2026-12-07). The diff compares the line as read (chromeOf, diagWhole).
        const shell = view.split("\n").find((l) => l.startsWith("SHELL "));
        const last = kept[kept.length - 1];
        if (this.shorten && shell && last && last.complete.split("\n").includes(shell)) view = view.replace(shell, SHELL_AS_BEFORE);
        answer = fioriPopupFirst(view);
      }
    }
    // The hints this view's run counted as given did not go out: they start over.
    if (carried) this.hints.delete(session);
    this.remember(session, view, complete, carried);
    return { text: answer, whole: answer === view };
  }
}

/**
 * `hinted` with its DIAG menu, keys, toolbar and columns lines as `complete`
 * has them: hintsOnce changes a view line for line, so the same line of the
 * view as the driver read it is what an "as listed before" stands for.
 */
function diagWhole(hinted: string, complete: string): string {
  if (hinted === complete) return hinted;
  const a = hinted.split("\n");
  const b = complete.split("\n");
  if (a.length !== b.length) return hinted;
  return a.map((l, i) => (chromeOf(l) || diagColumns(l) ? (b[i] as string) : l)).join("\n");
}

/**
 * `view` with each "as listed before" of a table's or a grid's columns put
 * back as `prev` lists them (the same control's), for comparing the two.
 */
export function legendsOf(prev: string, view: string): string {
  if (!view.includes("as listed before")) return view;
  const id = (line: string) => line.split("  ")[0] ?? "";
  const head = /^\S+ {2}(?:table|grid) {2}/;
  // Each control's legend line and its inline columns, in the view before.
  const legends = new Map<string, string>();
  const inline = new Map<string, string>();
  let table = "";
  for (const line of prev.replace(/^[~+=-] /gm, "").split("\n")) {
    if (head.test(line)) {
      table = id(line);
      const cols = /; columns: (.+?)(?: {2}\(.*\))?$/.exec(line)?.[1];
      if (cols && cols !== "as listed before") inline.set(table, cols);
    }
    const legend = /^ +columns: (.+)$/.exec(line)?.[1];
    if (legend && legend !== "as listed before" && table) legends.set(table, legend);
  }
  table = "";
  return view
    .split("\n")
    .map((line) => {
      if (head.test(line)) {
        table = id(line);
        const cols = inline.get(table);
        return cols ? line.replace(/; columns: as listed before/, `; columns: ${cols}`) : line;
      }
      const legend = /^( +)columns: as listed before$/.exec(line);
      const was = legend && legends.get(table);
      return was ? `${legend[1]}columns: ${was}` : line;
    })
    .join("\n");
}

/**
 * What `hintsOnce` keeps of a session: the screen it is on, the hints said there, and per window the DIAG
 * menu, keys and toolbar lines and each table's or grid's columns given last.
 */
export interface HintMemory {
  screen: string;
  seen: Set<string>;
  chrome?: Map<string, string>;
}

/**
 * A window's menu bar, standard toolbar or function keys line: the compact
 * view's `mbar  menubar  `, `tbar[0]  toolbar  `, `keys  keys  ` (every
 * surface), or the DIAG full view's `menu: `, `keys: `, `toolbar: `,
 * `greyed out (SAP does not offer...): ` (src/diag/view.ts windowLines).
 * `kind` keys it; `head` is what the line keeps when its rest is "as listed
 * before".
 */
/** A Fiori view's shell bar line, when it is as on the view before. */
const SHELL_AS_BEFORE = "SHELL as before";

function chromeOf(line: string): { kind: string; head: string } | undefined {
  if (line.startsWith("SHELL ")) return { kind: "SHELL", head: "SHELL " };
  const compact = /^(?:wnd\[\d+\]\/)?(mbar {2}menubar|tbar\[0\] {2}toolbar|keys {2}keys) {2}/.exec(line);
  if (compact) return { kind: compact[1] as string, head: compact[0] };
  const kind = /^(menu|keys|toolbar|greyed out)(?=: | \(SAP does not offer)/.exec(line)?.[1];
  return kind ? { kind, head: `${kind}: ` } : undefined;
}

/**
 * A list's line with its explanation of the row numbers (Web GUI, SAP GUI
 * scripting: 480 characters): the line before it, and the parts of it that
 * change, short ("rows numbered in the whole list", "row N is
 * usr/lbl[col,N+17]", "cells in columns 1,6,11"). Undefined for any other line.
 */
export function listHint(line: string): { head: string; parts: string[] } | undefined {
  const list = /^(\S+ {2}list {2}.*?) {2}\(((?:rows numbered in the whole list|rows here are screen rows|cell ids: ).*)\)$/.exec(line);
  if (!list) return undefined;
  const hint = list[2] ?? "";
  const at = /row N is (\S+) now/.exec(hint)?.[1];
  const cells = /\b(?:cell ids: |as cell ids count them: )(\S+?\[col,row\])/.exec(hint)?.[1];
  const cols = /rows without braces have their cells in columns ([\d,]+)/.exec(hint)?.[1];
  const numbered = hint.startsWith("rows numbered") ? "rows numbered in the whole list" : hint.startsWith("rows here") ? "screen rows" : "";
  return { head: list[1] ?? "", parts: [numbered, at ? `row N is ${at}` : cells ? `cell ${cells}` : "", cols ? `cells in columns ${cols}` : ""].filter(Boolean) };
}

/**
 * The compact view with its long hints said once per visit to a screen: a
 * list's explanation of its row numbers (480 characters), and the columns
 * of a table or grid (700 characters; inline in the line on DIAG, 1,600 for
 * VA03's items and 2,200 for VA02's), which a diff repeated with every
 * change of the line (live 2026-11-23). After the first time the list keeps
 * what changes (the cell id of row N, the columns of rows without braces);
 * a table's or grid's columns, while they are the same, are "as listed
 * before". Another screen, and the hints come again.
 *
 * DIAG's columns and a window's menu, keys and toolbar are "as listed
 * before" only when they are the ones given last for that control or
 * window: a tab or a scroll that showed others in between gives them whole,
 * and so does a view of the screen without the control (another tab).
 * `brief` false (a whole view asked for) gives them whole and counts them as
 * given.
 */
export function hintsOnce(text: string, memory: HintMemory, brief = true): string {
  const lines = text.split("\n");
  const head = /^TRANSACTION (\S*)\s+PROGRAM (\S*)\s+SCREEN (\S*)/.exec(lines[0] ?? "");
  if (!head) return text;
  const screen = head.slice(1).join("/");
  if (memory.screen !== screen) {
    memory.seen.clear();
    memory.chrome?.clear();
  }
  memory.screen = screen;
  let window = "0";
  const first = (key: string) => {
    if (memory.seen.has(key)) return false;
    memory.seen.add(key);
    return true;
  };
  let table = "";
  // DIAG columns of this view: a control not on it is forgotten, so that it comes whole when it is back (a tab).
  const shown = new Set<string>();
  const out = lines
    .map((line) => {
      window = /^WINDOW (\S+)/.exec(line)?.[1] ?? window;
      // A window's menu bar, standard toolbar and keys, as the agent was given them last on this visit (chromeOf).
      const chrome = chromeOf(line);
      if (chrome && memory.chrome) {
        const key = `${window} ${chrome.kind}`;
        const same = memory.chrome.get(key) === line;
        memory.chrome.set(key, line);
        return brief && same && line.length > 80 ? `${chrome.head}${LISTED}` : line;
      }
      if (/^\S+ {2}(?:table|grid) {2}/.test(line)) table = line.split("  ")[0] ?? "";
      // A table control's columns on a line of their own, under its line (ME21N: 700 characters).
      const legend = /^( +)columns: (.+)$/.exec(line);
      if (legend && (legend[2] ?? "").length > 120) {
        if (first(`columns ${table} ${legend[2]}`)) return line;
        return `${legend[1]}columns: as listed before`;
      }
      const list = listHint(line);
      if (list) {
        if (first(`list ${list.head.split("  ")[0]}`)) return line;
        return `${list.head}  (${list.parts.join("; ")}; as explained before)`;
      }
      // DIAG: the columns inline in the table's or grid's line (diagColumns), by window and control.
      const diag = diagColumns(line);
      if (diag) {
        const key = `${window} columns ${diag.control}`;
        const same = memory.chrome?.get(key) === diag.legend;
        memory.chrome?.set(key, diag.legend);
        shown.add(key);
        return brief && same && diag.legend.length > 120 ? `${diag.head}${LISTED}` : line;
      }
      const grid = /^(\S+ {2}(?:table|grid) {2}.*?; columns: )(.+?)( {2}\(.*\))?$/.exec(line);
      if (grid && (grid[2] ?? "").length > 120) {
        if (first(`columns ${line.split("  ")[0]} ${grid[2]}`)) return line;
        return `${grid[1]}as listed before${grid[3] ?? ""}`;
      }
      return line;
    })
    .join("\n");
  for (const key of [...(memory.chrome?.keys() ?? [])]) if (key.includes(" columns ") && !shown.has(key)) memory.chrome?.delete(key);
  return out;
}
