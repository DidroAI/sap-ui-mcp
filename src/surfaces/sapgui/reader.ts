/**
 * Reading a SAP GUI screen: the read a look and a judge share, its view, the control an id means, and the rows a list, a
 * table or a tree has to scroll to.
 */
import { compact, controlBlock } from "../../view/compact.js";
import { severalText } from "../../core/ids.js";
import { scrollAim, scrollAnswer } from "../../core/reads.js";
import { listTitleRows, readRows, type RowSource } from "../../view/rows.js";
import { type Action, ActionError, type LookOptions, NotAsRecalled, type Recalled, type SessionInfo } from "../../core/types.js";
import type { Control, Screen, SessionFacts } from "./facts.js";
import { forAgent, fullView, listsOnly, shownTexts } from "./format.js";
import { type ListPlace, titleGuess } from "./list.js";
import { HostTimeout } from "./host.js";
import { relativeId, resolveStrict } from "./resolve.js";
import { blockedLine, blockedTitle, blockingBox } from "./dropped.js";
import { classicStopText, debuggerPosition, isClassicDebugger, isDebugger } from "./debugger.js";
import { masker } from "../../mask/mask.js";
import { boxSapGui, maskAsk, maskedControls, type SapGuiMask, screenKey, SHOT_MOVING_REFUSAL } from "./mask.js";
import { type MainScreen, SapguiConnection } from "./connection.js";
import { PREFIX, stoppedAt } from "./stops.js";

/** How soon after an action returned a read that finds the classic debugger takes the stop as that action's. */
const ARM_MS = 5000;

/** How long a screen read may serve the step that follows it (assess, then act). */
export const FRESH_MS = 1500;

/** A step in SAP can run long (a report, a large list): actions get more time than reads. */
export const ACT_MS = 180_000;

/**
 * How long a screen read may serve a look (the judge's, a read step of a batch; never the check right before an
 * action, LookOptions.fresh): only with nothing sent since, and SAP GUI saying the same screen then (sameScreen).
 */
const SAME_MS = 300;

/** Leading zeros aside: "0100" and "100" are one screen number. */
const screenNumber = (n: string | undefined) => (n ?? "").replace(/^0+(?=\d)/, "");

/**
 * Whether the session's facts, read now (op "info": cheap, no walk of the controls), say the screen `read` shows:
 * not busy, no box that blocks it, the same transaction, program, screen number, active window and windows with
 * their titles. A popup in front, another dynpro, a busy session: not the same.
 */
export function sameScreen(facts: SessionFacts, read: Screen): boolean {
  if (facts.busy || blockingBox(facts.boxes, facts.connectionString, facts.windows)) return false;
  if ((facts.transaction ?? "") !== (read.transaction ?? "") || (facts.program ?? "") !== (read.program ?? "")) return false;
  if (screenNumber(facts.screen) !== screenNumber(read.screen) || (facts.activeWindow ?? "wnd[0]") !== (read.activeWindow ?? "wnd[0]")) return false;
  const now = facts.windows ?? [];
  return now.length === read.windows.length && now.every((w, i) => w.id === read.windows[i]?.id && w.title === read.windows[i]?.title);
}

/**
 * Whether two reads of the screen are the same, control for control and fact for fact: every window, control, text,
 * tick and row, the active window and the control that has the focus. The order of an object's keys does not count.
 */
export function sameRead(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => sameRead(x, b[i]));
  const of = (o: object) => o as Record<string, unknown>;
  const keys = (o: object) => Object.keys(o).filter((k) => of(o)[k] !== undefined);
  const ka = keys(a);
  return ka.length === keys(b).length && ka.every((k) => sameRead(of(a)[k], of(b)[k]));
}

/** A whole read given to the judge of an action with no new read (Driver.recall): the read stays with the driver that took it. */
class Recall implements Recalled {
  constructor(
    readonly view: string,
    readonly screen: Screen,
    readonly by: object,
  ) {}
}

/**
 * What a scroll of a classic list sends: a line of SAP's scrollbar (from 0, below the list's title rows). "to" is a row as
 * "rows" numbers it, title rows included (a title row is the top), or next, prev, first, last from where the list was.
 */
export function listLine(to: number | string, bar: { position: number; maximum: number; pageSize: number }, titles: number): number | string {
  const n = typeof to === "number" ? to : /^\s*\d+\s*$/.test(to) ? Number(to) : undefined;
  const page = Math.max(1, bar.pageSize);
  const want = n !== undefined ? n - titles : to === "next" ? bar.position + page : to === "prev" ? bar.position - page : to === "first" ? 0 : to === "last" ? bar.maximum : undefined;
  return want === undefined ? to : Math.max(0, Math.min(want, bar.maximum));
}

/** The ids of the controls of the main window's screen area, which a popup over it leaves readable. */
function usrOf(screen: Screen): string {
  const main = screen.windows.find((w) => w.id === "wnd[0]");
  return (main?.controls ?? [])
    .map((c) => c.id)
    .filter((id) => id.startsWith("wnd[0]/usr/"))
    .sort()
    .join("\n");
}

/** The main window's place when `screen` is read with no popup open (the session's Program is then the main window's). */
export function mainOf(screen: Screen): MainScreen | undefined {
  if ((screen.activeWindow ?? "wnd[0]") !== "wnd[0]" || screen.windows.length > 1 || !screen.program) return undefined;
  return { transaction: screen.transaction, program: screen.program, screen: screen.screen, title: screen.windows[0]?.title ?? "", usr: usrOf(screen) };
}

/**
 * The main window's program and screen while a popup is open. SAP GUI scripting names the program of the
 * active window only (Info.Program: the popup's, SAPLSPO4 300), where the Web GUI and DIAG views name the
 * main window's. It is the one `last` saw with no popup open, when the transaction, the main window's title
 * and the controls of its screen area are all still the same: an action may have moved the main window to
 * another dynpro under the same title before it opened the popup, with no read in between. Else unknown, and
 * the header keeps the popup's. The header's PROGRAM and SCREEN key the screen for view/views.ts (hints,
 * diffs) and cli/route.ts (the logon screen): a key of the wrong screen is worse than the popup's own.
 */
export function mainScreen(screen: Screen, last: MainScreen | undefined): { program: string; screen: string } | undefined {
  if (!last || (screen.activeWindow ?? "wnd[0]") === "wnd[0]") return undefined;
  const main = screen.windows.find((w) => w.id === "wnd[0]");
  if (!main || last.transaction !== screen.transaction || last.title !== main.title || last.usr !== usrOf(screen)) return undefined;
  return { program: last.program, screen: last.screen };
}

/** The header's system, client and user: the screen read names the system, the client and the user (the session too). */
export function sapguiIdentity(screen: Screen, info: SessionInfo, main?: { program: string; screen: string }): { system?: string; client?: string; user?: string; program?: string; screen?: string } {
  const system = screen.system || info.system;
  const client = screen.client || info.client;
  const user = screen.user || info.user;
  return { ...(system ? { system } : {}), ...(client ? { client } : {}), ...(user ? { user } : {}), ...(main ?? {}) };
}

export function sessionInfo(s: SessionFacts, where: string, blocked = blockingBox(s.boxes, s.connectionString, s.windows)): SessionInfo {
  const info: SessionInfo = { id: PREFIX + s.id, surface: "sapgui", where };
  if (s.system) info.system = s.system;
  if (s.client) info.client = s.client;
  if (s.user) info.user = s.user;
  if (s.transaction) info.transaction = s.transaction;
  const at = stoppedAt(s.debugger);
  const title = s.debugger
    ? `${s.debugger.classic ? "Classic ABAP Debugger" : `ABAP Debugger${s.debugger.session ? ` of session ${s.debugger.session}` : ""}`}${at ? `, stopped at ${at}` : ""}`
    : s.busy
      ? "(busy)"
      : s.windows?.[0]?.title;
  if (blocked) info.title = blockedTitle(blocked, title);
  else if (title) info.title = title;
  return info;
}

/** A SAP GUI session that is read. */
export abstract class SapguiReader extends SapguiConnection {
  /** The screen right after the agent's own step answered: its place becomes the stop's (keepOwn). */
  protected async adopting(): Promise<Screen> {
    this.adopt = true;
    try {
      return await this.screen();
    } finally {
      this.adopt = false;
    }
  }

  protected async screen(reuse = false): Promise<Screen> {
    if (reuse && this.last && Date.now() - this.last.at < FRESH_MS) return this.last.screen;
    const paged = Object.keys(this.treeFrom).length > 0;
    const sent = this.sent;
    const screen = listsOnly(await this.ask<Screen>("screen", paged ? { treeFrom: this.treeFrom } : {}));
    // A tree that is gone takes its place in the paging with it.
    if (paged && !Object.keys(this.treeFrom).every((id) => screen.windows.some((w) => w.controls.some((c) => c.id === id)))) this.treeFrom = {};
    this.last = { at: Date.now(), screen, sent };
    this.blocked = blockingBox(screen.boxes, screen.connectionString, screen.windows);
    const armed = this.armed !== undefined && Date.now() - this.armed <= ARM_MS;
    this.armed = undefined;
    const place = isClassicDebugger(screen) && armed ? debuggerPosition(screen) : undefined;
    // This session's own step stopped in the classic debugger, in its own window; only with its place read.
    if (place?.program) {
      this.debug.own.set(this.sid, { held: this.sid, at: Date.now(), place });
      this.debug.idle.delete(this.sid);
      this.debug.expired?.delete(this.sid);
      this.stopNote = classicStopText(stoppedAt(place), this.writesOff);
    } else if (isDebugger(screen)) this.keepOwn(screen);
    else if (this.debug.own.get(this.sid)?.held === this.sid) this.debug.own.delete(this.sid);
    const main = mainOf(screen);
    if (main) this.main = main;
    return screen;
  }

  async refresh(): Promise<SessionInfo> {
    const facts = await this.ask<SessionFacts>("info");
    this.blocked = blockingBox(facts.boxes, facts.connectionString, facts.windows);
    if (facts.sessionNumber) this.debug.numbers?.set(this.sid, facts.sessionNumber);
    this.info = sessionInfo(facts, this.info.where);
    // Whether SAP GUI says the screen last read, now (recall): known with the facts every judgement begins with.
    const last = this.last;
    if (last && last.sent === this.sent && sameScreen(facts, last.screen)) last.told = Date.now();
    else if (last) delete last.told;
    return this.info;
  }

  /**
   * The last whole read, for the judge of a call's first action: no step was sent since it, it is no read with what a
   * "set" changed, no box blocks the session, and the session's facts taken a moment ago (refresh) say that screen,
   * not busy. A model's turn passed since that read, so anything may have changed on the screen: the action runs only
   * once the check right before the act has read the screen whole and found it this very read (lookScreen). The
   * debugger's screens are read each time: the program moves under them.
   */
  recall(): Recalled | undefined {
    const last = this.last;
    if (!this.recalls || !last || last.typed || last.sent !== this.sent || this.blocked || this.stopNote || isDebugger(last.screen)) return undefined;
    if (last.told === undefined || Date.now() - last.told >= SAME_MS) return undefined;
    return new Recall(this.agentView(last.screen), last.screen, this);
  }

  /** The read a judge took from before, as this driver gave it; `last`: only while it is still the last read, with no step sent since. */
  protected recalledRead(r: Recalled, last: boolean): Screen {
    if (!(r instanceof Recall) || r.by !== this) throw new NotAsRecalled();
    if (last && (this.last?.screen !== r.screen || this.last.sent !== this.sent)) throw new NotAsRecalled();
    return r.screen;
  }

  /** The compact view of a read: what SAP GUI adds around the transaction is left out (forAgent). */
  private agentView(screen: Screen): string {
    const agent = forAgent(this.numbered(screen));
    return compact(fullView(agent), { identity: sapguiIdentity(screen, this.info, mainScreen(screen, this.main)), shown: shownTexts(agent) });
  }

  /**
   * The screen for a look: the last read when it is under SAME_MS old, nothing was sent since, and SAP GUI says the
   * same screen now (one "info", no walk of the controls); else a new read. The judge's look and a batch's read steps
   * come ms after a read: each read walks every control over COM. Never for `fresh`, the check right before an action
   * (act-engine.ts actAsJudged): info says no tick, button or field, and that check must see them.
   */
  private async lookScreen(fresh = false, recalled?: Recalled): Promise<Screen> {
    // The check of an action judged on a read from before (recall): the screen is read whole, and it must be that
    // read in everything, also in what no view says (the control that has the focus, which Enter presses).
    if (fresh && recalled) {
      const judged = this.recalledRead(recalled, false);
      const now = await this.screen();
      if (!sameRead(judged, now)) throw new NotAsRecalled();
      return now;
    }
    const last = this.last;
    // Right after "set" or "focus" the screen is the last read with that change: SAP GUI has not gone to the server.
    if (last?.typed === true) return this.screen(true);
    if (!fresh && last && last.sent === this.sent && Date.now() - last.at < SAME_MS && !this.blocked && !isDebugger(last.screen)) {
      // SAP GUI did not answer: that is the answer, not a wait of a read more. Another failure: the read says it.
      const facts = await this.ask<SessionFacts>("info").catch((e: unknown) => {
        if (e instanceof HostTimeout) throw e;
        return undefined;
      });
      if (facts && this.last === last && this.sent === last.sent && sameScreen(facts, last.screen)) {
        if (facts.sessionNumber) this.debug.numbers?.set(this.sid, facts.sessionNumber);
        return last.screen;
      }
    }
    return this.screen();
  }

  async focused(): Promise<string | undefined> {
    const screen = await this.lookScreen();
    return screen.focus || undefined;
  }

  async look(options: LookOptions): Promise<string> {
    // A debugger left idle once its program ended: what it is, as the answer (F8 to the end is no error).
    const screen = await this.lookScreen(options.fresh === true, options.recalled).catch((e: unknown) => {
      if (!options.id && e instanceof ActionError && !(e instanceof NotAsRecalled) && this.debug.idle.has(this.sid)) return e.message;
      throw e;
    });
    if (typeof screen === "string") return screen;
    const full = fullView(this.numbered(screen));
    // The compact view leaves out what SAP GUI adds around the transaction (forAgent); the full view keeps all.
    if (!options.id) {
      const note = [this.blocked ? blockedLine(this.blocked) : "", this.stopNote ?? ""].filter(Boolean).join("\n") || undefined;
      this.stopNote = undefined;
      const said = (view: string) => (note ? `${note}\n${view}` : view);
      if (!options.compact) return said(full);
      return said(this.agentView(screen));
    }
    const target = this.strict(screen, options.id);
    const missing = () => new ActionError(`No control "${options.id}" on this screen. Use an id from sap_look (the screen may have changed).`);
    if (!target) throw missing();
    const id = target.id;
    if (options.rows) {
      const before = controlBlock(full, id);
      return readRows(
        this.rowSource(target),
        options.id,
        options.rows.from,
        options.rows.to,
        options.cols,
        // The control as the screen showed it: a table control goes back there, and rows the range skips are said.
        before === undefined ? undefined : { block: before, screen: full },
        options.until,
      );
    }
    let block = controlBlock(full, id);
    if (!block) throw missing();
    // Every entry of a dropdown, also those the view cuts.
    if (target.type === "GuiComboBox" && (target.entries?.length ?? 0) > 30)
      block = `${block.replace(/ {2}\d+ options: .*$/, "")}  ${target.entries?.length} options: ${(target.entries ?? []).map(([k, v]) => `${k.trim()}:${v.trim()}`).join(", ")}`;
    return options.compact ? compact(block, { dropdowns: false, maxChars: 0, screen: full }) : block;
  }

  /** The control an id means on the screen read; an id that names several is refused. */
  protected strict(screen: Screen, ident: string): Control | undefined {
    const r = resolveStrict(screen, ident);
    if ("several" in r) throw new ActionError(severalText(ident, r.several));
    return "control" in r ? r.control : undefined;
  }

  /**
   * Moves a grid, a table control, a list or a long tree; answers where it is now. A classic list's rows are numbered
   * as "rows" and the view number them, title rows included (SAP-143): "to" and the answer too, unless `lines` (a read
   * of "rows" moves the list by its lines below the title rows, as SAP's scrollbar counts them).
   */
  protected async scroll(target: Control, to: number | string, timeoutMs = ACT_MS, lines = false): Promise<string> {
    const id = target.id;
    const sideways = to === "right" || to === "left" || to === "rightmost" || to === "leftmost";
    // A grid's view reads every column, on screen or not; a tree or an editor has no columns to move.
    if (sideways && target.type === "GuiShell" && target.sub === "GridView") return `nothing to scroll sideways: the view reads every column of ${id}, on screen or not; a cell is set or selected by its column name`;
    if (sideways && target.type === "GuiShell") throw new ActionError(`${id} does not scroll sideways: only a table control or a list moves its columns.`);
    if (target.type === "GuiShell" && target.sub === "Tree" && target.tree) {
      // SAP GUI gives every node on show whatever the tree is scrolled to: only a tree longer than one read is paged.
      const t = target.tree;
      const page = t.nodes.length;
      const from = t.first ?? 0;
      if (page >= t.shown && from === 0) return `all ${t.shown} nodes of ${id} are in the view: nothing to scroll`;
      const max = Math.max(0, t.shown - page);
      const want = typeof to === "number" ? to : to === "next" ? from + page : to === "prev" ? from - page : to === "first" ? 0 : to === "last" ? max : from;
      const first = Math.max(0, Math.min(want, Math.max(max, 0)));
      this.treeFrom = { ...this.treeFrom, [id]: first };
      this.last = undefined;
      return `scrolled ${id}: nodes ${first} to ${Math.min(first + page, t.shown) - 1} of ${t.shown}`;
    }
    // A list's `scroll` says only that its vertical scrollbar moves: a short, wide list still scrolls sideways (the host answers when it cannot).
    const scrolls = (target.type === "GuiShell" && (target.sub === "GridView" || target.sub === "AbapEditor")) || target.type === "GuiTableControl" || (target.type === "GuiUserArea" && (target.scroll || sideways));
    if (!scrolls) throw new ActionError(`${id} does not scroll: "scroll" works on a grid, a table control, a tree, a list or an ABAP editor.`);
    // The screen the scroll began on: a list's title rows measured below are kept with it.
    const start = this.last?.screen;
    this.last = undefined;
    // A list: its title rows, measured as a read of "rows" measures them (a page one line on), so that "to" and the answer
    // take the numbers "rows" gives. "next" and the like are then made rows of SAP's scrollbar, from where the list was.
    const bar = target.type === "GuiUserArea" && !sideways && !lines ? target.scroll : undefined;
    const measured = bar ? await listTitleRows(this.rowSource(target)).catch(() => undefined) : undefined;
    // Kept for the list's later views and actions (SAP-253), with the screen the scroll began on.
    if (measured !== undefined && start) this.listTitles.set(start, target, measured);
    const titles = measured ?? 0;
    const sent = bar && titles ? listLine(to, bar, titles) : to;
    const r = await this.send<{ from?: number; first?: number; visible?: number; total?: number }>({ do: "scroll", id, to: sent }, timeoutMs);
    // The measure's reads are from before this scroll: none of them is the screen now (a judge right after took one).
    this.last = undefined;
    this.scrolled = { id, ...(typeof r.first === "number" ? { first: r.first } : {}) };
    this.landing = measured !== undefined && typeof r.first === "number" ? { id, first: r.first, titles: measured, sent: this.sent, program: start?.program, screen: start?.screen } : undefined;
    if (bar && titles) r.from = bar.position;
    if (r.first === undefined) return `scrolled ${id}`;
    // Sideways: the horizontal scrollbar counts the columns that scroll; the view says which are on screen now.
    if (sideways) return r.first === (r.from ?? r.first) ? `${id} cannot move further ${to.replace(/most$/, "")}` : `scrolled ${id} sideways: the view lists the columns on screen now`;
    const last = Math.min((r.first ?? 0) + (r.visible ?? 1), r.total ?? Number.MAX_SAFE_INTEGER) - 1;
    const unit = target.sub === "AbapEditor" ? "lines" : "rows";
    const from = r.from ?? r.first;
    const aimed = unit === "rows" ? scrollAim(sent, from, r.visible, r.total) : undefined;
    // SAP kept the control short of the row asked for: an error or a warning in the status bar holds the screen.
    let why = "";
    if (r.first === from && aimed !== undefined && aimed !== r.first) {
      const bar = (await this.screen().catch(() => undefined))?.windows.flatMap((w) => w.controls).find((c) => c.type === "GuiStatusbar" && (c.messageType === "E" || c.messageType === "W"));
      if (bar) why = `SAP holds the screen while the status bar shows the ${bar.messageType === "E" ? "error" : "warning"} "${bar.text ?? ""}": ${bar.messageType === "E" ? "correct the field it is about, then Enter" : "Enter accepts it"}; then scroll`;
    }
    // A list's lines are said as rows from its top, title rows included: at its top from row 0, the title rows on screen too.
    const row = (n: number) => (titles && n > 0 ? n + titles : n);
    const shownLast = titles ? last + titles : last;
    const total = titles && r.total !== undefined ? r.total + titles : r.total;
    return scrollAnswer({ id, unit, from: row(from), first: row(r.first), last: shownLast, total, aimed: aimed === undefined ? undefined : row(aimed), why });
  }

  /**
   * Whether the last read, moments ago and with nothing sent since, shows `id` with `row` as its first row: a table
   * control's first row, a list's scrollbar (SAP's lines). A scroll there would move nothing.
   */
  private standsAt(id: string, row: number): boolean {
    const last = this.last;
    if (!last || last.sent !== this.sent || Date.now() - last.at >= FRESH_MS) return false;
    const c = last.screen.windows.flatMap((w) => w.controls).find((x) => x.id === id);
    if (c?.type === "GuiTableControl") return (c.firstRow ?? 0) === row;
    if (c?.type === "GuiUserArea" && c.scroll) return c.scroll.position === row;
    return false;
  }

  /**
   * Where a scrolled classic list stands, for its view and for "row" in an action: its first line and its title rows,
   * as measured (listTitles), else as its screen suggests (titleGuess: the view numbers with that, and an action
   * measures them before it acts, listRowInView). Undefined at its top, where a row is the screen row.
   */
  protected placeOf(screen: Screen, area: Control): (ListPlace & { measured: boolean }) | undefined {
    const first = area.scroll?.position ?? 0;
    if (area.type !== "GuiUserArea" || !first) return undefined;
    let known = this.listTitles.get(screen, area);
    // The first read after this driver's own scroll of the list: the count it measured holds there.
    const l = this.landing;
    if (known === undefined && l && l.id === area.id && l.first === first && l.sent === this.sent && l.program === screen.program && l.screen === screen.screen) {
      this.listTitles.set(screen, area, l.titles);
      known = l.titles;
    }
    const titles = known ?? titleGuess(screen, area);
    return titles === undefined ? undefined : { first, titles, measured: known !== undefined };
  }

  /** The screen with each scrolled list's title rows on its user area (facts.ts titleRows), for its view. A copy. */
  private numbered(screen: Screen): Screen {
    let changed = false;
    const windows = screen.windows.map((w) => ({
      ...w,
      controls: w.controls.map((c) => {
        const at = c.type === "GuiUserArea" && c.scroll?.position ? this.placeOf(screen, c) : undefined;
        if (!at) return c;
        changed = true;
        return { ...c, titleRows: at.titles, ...(at.measured ? {} : { titlesGuessed: true }) };
      }),
    }));
    return changed ? { ...screen, windows } : screen;
  }

  /** A list's rows for a read of "rows" or a measure of its title rows: moved by SAP's scrollbar, read from the screen. */
  protected rowSource(target: Control): RowSource {
    // The last read serves the next block: the control already stood where scrollTo was asked to put it.
    let kept = false;
    let landed: number | undefined;
    // The read of the list nearest its top: its title rows are kept with a count measured (titles).
    let top: Screen | undefined;
    const area = (s: Screen) => s.windows.flatMap((w) => w.controls).find((c) => c.id === target.id);
    return {
      scrollTo: async (row) => {
        kept = false;
        landed = undefined;
        // A list with no scrollbar (all its rows on screen, MI24 live) has nothing to scroll: its rows are read as they are.
        if (target.type === "GuiUserArea" && !target.scroll) return;
        if (this.standsAt(target.id, row)) {
          kept = true;
          landed = row;
          return;
        }
        this.scrolled = undefined;
        await this.scroll(target, row, ACT_MS, true);
        const s = this.scrolled as { id: string; first?: number } | undefined;
        if (s?.id === target.id) landed = s.first;
      },
      block: async () => {
        const read = kept && this.last ? this.last.screen : await this.screen();
        kept = false;
        if (!top || (area(read)?.scroll?.position ?? 0) < (area(top)?.scroll?.position ?? 0)) top = read;
        const now = fullView(read);
        const block = controlBlock(now, target.id);
        return block === undefined ? undefined : { block, screen: now };
      },
      landed: () => landed,
      titles: (n) => {
        const at = top && area(top);
        if (top && at) this.listTitles.set(top, at, n);
      },
    };
  }

  /** The control an action's id means: on the screen read, or asked from SAP GUI (menu entries are not in the read). */
  protected async target(screen: Screen, action: Action): Promise<Control | undefined> {
    if (typeof action.id !== "string" || !action.id.trim()) return undefined;
    const found = this.strict(screen, action.id);
    if (found) return found;
    const id = relativeId(action.id);
    if (!id.startsWith("wnd[")) return undefined;
    const r = await this.ask<{ found: boolean; control?: Control }>("describe", { control: id });
    if (!r.found || !r.control) return undefined;
    // A menu entry: the menus above it too, which some rules read ("Output > Header > Edit", assess.ts assessMenu).
    if (r.control.type !== "GuiMenu") return r.control;
    const above: string[] = [];
    for (let up = id.replace(/\/menu\[\d+\]$/, ""); /\/mbar\/menu\[\d+\]/.test(up); up = up.replace(/\/menu\[\d+\]$/, "")) {
      const p = await this.ask<{ found: boolean; control?: Control }>("describe", { control: up });
      if (!p.found || !p.control) break;
      above.push(p.control.text ?? "");
    }
    return above.length ? { ...r.control, above } : r.control;
  }

  async screenshot(): Promise<Buffer> {
    // Password fields boxed always, listed fields with SAP_MASK_FIELDS (surfaces/sapgui/mask.ts).
    const m = masker();
    const shot = () => this.ask<{ png: string; mask?: SapGuiMask }>("screenshot", { mask: maskAsk(m) });
    if (!m.on) {
      const r = await shot();
      return boxSapGui(Buffer.from(r.png, "base64"), r.mask, m);
    }
    // The screen, for the values it holds and what its grids and trees show: read on the side, so that the next look
    // and action find it as it was. Read before and after the picture, as the browser's is (surfaces/browser/mask.ts
    // maskedShot): a person who scrolls a grid between the read and the picture shows rows the read does not have,
    // and a grid judged safe from the rows before would stay unboxed. A screen that changed is taken once more.
    const read = async () => {
      const screen = listsOnly(await this.ask<Screen>("screen", Object.keys(this.treeFrom).length ? { treeFrom: this.treeFrom } : {}));
      m.learnView(fullView(screen));
      return { screen, as: screenKey(screen) };
    };
    let before = await read();
    for (let i = 0; i < 2; i++) {
      // The host says where the fields are right before it takes the picture (host-lib.ps1 Op-Screenshot). A person who
      // scrolls the screen, drags a splitter or resizes the window in between moves a field away from its box, and no
      // read says so. A second picture's places, said right after the first picture, must be the first's: the boxes
      // then hold for it. Without a box to draw, a field that moves shows nothing listed (a scroll adds no field).
      const r = await shot();
      const next = r.mask && maskedControls(r.mask, m, before.screen).length ? await shot() : r;
      const after = await read();
      if (after.as === before.as && screenKey(r.mask) === screenKey(next.mask)) return boxSapGui(Buffer.from(r.png, "base64"), r.mask, m, after.screen);
      before = after;
    }
    throw new ActionError(SHOT_MOVING_REFUSAL);
  }
}
