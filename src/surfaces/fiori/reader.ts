/**
 * Reading a Fiori screen: the view of a look, a control's lines, and rows a table has to load or scroll to.
 */
import type { ElementHandle, Frame } from "playwright-core";
import { within } from "../browser/tab.js";
import { maskedScreenshotTab } from "../browser/mask.js";
import { ActionError, type LookOptions } from "../../core/types.js";
import { ROW_CAP } from "../../core/reads.js";
import { webguiLookInFrame, webguiSessionOf, webguiView } from "../webgui/index.js";
import { frozenAt, notFrozen, TabFrozen, tabAnswers, unlessFrozen } from "../browser/frozen.js";
import { webdynproHas, webdynproLookInFrame } from "../webdynpro/index.js";
import { closestFioriIds, noControl, viewHandles } from "./risk.js";
import { masker } from "../../mask/mask.js";
import { drawsItsOwn, PLAIN_FAILED, PLAIN_MAX, PLAIN_MS, plainPart, plainText } from "./plain.js";
import { pageWatch } from "./watch.js";
import { type ControlRequest, TARGET_ATTR } from "./page/types.js";
import { ui5Control } from "./page/control.js";
import { ui5Idle, ui5TablesLoading } from "./page/idle.js";
import { ui5Look } from "./page/look.js";
import { originOfUrl } from "./requests.js";
import { logonState, FIORI_LOGGED_OFF } from "./session.js";
import { frameShown, FRAME_MIN, unreadFrameNote, framePointers, WEBGUI_MARK, WEBDYNPRO_MARK } from "./frames.js";
import { blankPageNote } from "./open.js";
import { FioriPage } from "./page-access.js";

/** How often a growing list is read again for the rows it was asked for, 250 ms apart, when idle did not see them come. */
const GROW_POLLS = 12;

/** The note of a look whose range is past the rows a growing list has loaded: the last loaded, and how many there are. */
const LOADED_SHORT = /^NOTE rows \d+-\d+: the page has loaded rows 0-(-?\d+) of (\d+); to load more/m;

/** The ids of the table rows a compact Fiori view holds ("ColumnListItem #__clone19 row: ...", "Row #row0 row 3: ..."): 60 at most. */
export function rowHandles(view: string): string[] {
  const out: string[] = [];
  for (const l of view.split("\n")) {
    const id = /^\s*(?:POPUP )?[\w.]+ #(\S+) row(?: \d+)?: /.exec(l)?.[1];
    if (id && !out.includes(id)) out.push(id);
    if (out.length >= 60) break;
  }
  return out;
}

/** ui5Look's note on rows of a grid table it does not draw: the first and last drawn, and how many rows there are. */
const GRID_SHORT = /^NOTE rows \d+-\d+: the table shows rows (\d+)-(-?\d+)(?: of (\d+))?;/m;

/** Actions that may name a table and a row of it ("row"): they act on the row (`onRow`). */
/** How long a look waits for tables on screen that are still loading or not bound yet (ui5TablesLoading), at most. */
const TABLE_WAIT_MS = 3000;

/** A change token of a frame that can be compared (pageWatch): not "" (nothing watches there) nor "busy". */
const isMark = (m: string) => m !== "" && m !== "busy";

export const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * A look given again (FioriDriver.look): the view, the page's change token in each frame when it was read, and the
 * frames and address it was read on.
 */
interface Seen {
  view: string;
  marks: string[];
  frames: Frame[];
  urls: string[];
  url: string;
}

/** A Fiori tab that is read. */
export abstract class FioriReader extends FioriPage {
  /** The last plain look of each kind (compact or full), while the page has not changed since. */
  protected seen = new Map<string, Seen>();
  /**
   * The rows of the last plain compact look, by their ids in it: what the agent holds of the page's tables. The next
   * compact look keeps those its table still draws on screen, out of the viewport too (page/look.ts Ui5LookOptions.held).
   */
  private heldRows: string[] = [];

  /**
   * A line for each frame on screen that is not read, so the screen is not taken for all there is (#368: an SAP
   * Analytics Cloud story in the launchpad). Its origin only: an address may carry a session or business data.
   * `around`: the pages whose frames are named, the launchpad's, its UI5 and its Web Dynpro apps'. Web GUI's reader
   * reads the frames of its own screen (an HTML viewer), and a frame inside one that is not read is part of it.
   */
  private async unreadNotes(unread: Frame[], around: Frame[]): Promise<string[]> {
    const out = new Set<string>();
    const place = (el: ElementHandle) =>
      el.evaluate((e) => {
        const f = e as HTMLIFrameElement;
        const r = f.getBoundingClientRect();
        // Web Dynpro's own error page is in its view, and SAP Companion's tour has a note of its own (ui5Look).
        const known = f.id === "--ls-errorFrame" || !!f.closest("[class*='help4-']");
        const drawn = f.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) !== false && r.right + scrollX > 0 && r.bottom + scrollY > 0;
        return { w: known || !drawn ? 0 : r.width, h: r.height, src: f.src ?? "" };
      });
    for (const parent of around) {
      if (parent !== this.page.mainFrame() && !(await frameShown(parent))) continue;
      for (const f of unread) {
        if (f.parentFrame() !== parent) continue;
        const el = await within(f.frameElement().then(place), 3000, undefined).catch(() => undefined);
        if (!el || el.w < FRAME_MIN.w || el.h < FRAME_MIN.h) continue;
        if (this.apart.has(f)) {
          // Its own address is not known. The one it was given is the launchpad's or none when a script or a form took it on.
          const given = originOfUrl(el.src);
          out.add(unreadFrameNote(/^https?:/.test(given) && given !== originOfUrl(parent.url()) ? given : undefined, "apart"));
          continue;
        }
        const origin = [f.url(), el.src].map(originOfUrl).find((o) => /^https?:/.test(o));
        if (!origin) continue;
        const loaded = await this.quickOf(f, () => f.evaluate(() => document.readyState === "complete").catch(() => false), 1000, false);
        out.add(unreadFrameNote(origin, loaded ? "page" : "loading"));
      }
      if (await within(this.unlisted(parent), 3000, false).catch(() => false)) out.add(unreadFrameNote(undefined, "apart"));
    }
    return [...out];
  }

  // ---- look

  look(options: LookOptions): Promise<string> {
    return this.phases.time(
      "look",
      async () => {
        // A tab a Web GUI app in it left frozen is asked once, briefly: said at once while it still does not answer (SAP-235).
        await tabAnswers(this.page);
        // A plain look (the screen, compact or full) on a page that has not changed since it was read: that read.
        // The server's own compact read (the recorder's) is kept apart: it holds no rows of the agent's view (heldRows).
        const kind = options.id || options.page || options.rows || options.cols?.length ? undefined : options.compact ? (options.keep ? "compact-own" : "compact") : "full";
        const seen = kind ? this.seen.get(kind) : undefined;
        if (seen && (await this.unchanged(seen))) return { view: seen.view, again: true };
        if (kind) this.seen.delete(kind);
        // Right after an action the page was already waited for. Else the session left the page alone since its last
        // wait: UI5 is asked at once, and waited for when it has work (ui5Idle's atOnce).
        if (Date.now() - this.idleAt > 800) await this.idle(Math.min(this.options.idleTimeoutMs, 15_000), true);
        // The wait found a page that does not answer: said, not read as a page without UI5.
        await tabAnswers(this.page);
        // The page's token before the read and after it: the same, the read is of that page and can be given again.
        const frames = this.liveFrames();
        const url = this.page.url();
        const marks = kind ? await this.marks("start") : undefined;
        const view = await this.lookNow(options);
        // A tab that stopped answering while it was read: what was read of it is not the screen (SAP-235).
        notFrozen(this.page);
        // The agent's view of the page (not a read for the server's own bookkeeping): the rows it holds now.
        if (kind === "compact") this.heldRows = rowHandles(view);
        if (kind && marks?.length && marks.every(isMark)) {
          const after = await this.marks("check");
          const now = this.liveFrames();
          if (after && same(after, marks) && now.length === frames.length && now.every((f, i) => f === frames[i]) && this.page.url() === url)
            this.seen.set(kind, { view, marks, frames, urls: frames.map((f) => f.url()), url });
        }
        return { view, again: false };
      },
      (r) => (r.again ? "unchanged" : undefined),
    ).then((r) => r.view);
  }

  /**
   * The page's change token in each frame (pageWatch), in the order of liveFrames; undefined when the frames changed
   * meanwhile. "start" puts the watch in where it is not yet.
   */
  private async marks(op: "start" | "check"): Promise<string[] | undefined> {
    return this.phases.time("watch", async () => {
      const frames = this.liveFrames();
      const out: string[] = [];
      for (const f of frames) out.push(String((await this.quickOf(f, () => f.evaluate(pageWatch, { op, ignore: TARGET_ATTR }).catch(() => ""), 2000, "")) ?? ""));
      const now = this.liveFrames();
      return now.length === frames.length && now.every((f, i) => f === frames[i]) ? out : undefined;
    });
  }

  /**
   * Is the page as it was when `seen` was read? Its address, its frames (the same ones, at the same addresses), each
   * frame's change token, and nothing pending or busy in a UI5 frame (ui5Idle's quick look). Anything that cannot
   * tell: no.
   */
  private async unchanged(seen: Seen): Promise<boolean> {
    try {
      if (this.page.url() !== seen.url) return false;
      const frames = this.liveFrames();
      if (frames.length !== seen.frames.length || frames.some((f, i) => f !== seen.frames[i] || f.url() !== seen.urls[i])) return false;
      const marks = await this.marks("check");
      if (!marks || !same(marks, seen.marks)) return false;
      for (const f of frames) {
        const r = await this.quickOf(f, () => f.evaluate(ui5Idle, { timeoutMs: 0, recordReplay: this.recordReplay, quick: true }).catch(() => "busy"), 2000, "busy");
        if (r !== "idle" && r !== "no UI5") return false;
      }
      return true;
    } catch {
      return false;
    }
  }

  private async lookNow(options: LookOptions): Promise<string> {
    const info = await this.refresh();
    let found = await this.frames();
    // A frame whose page had only just come has not run its scripts yet: asked once more when it has loaded.
    const early = found.unread.filter((f) => !this.apart.has(f));
    if (early.length) {
      await Promise.all(early.map((f) => within(Promise.resolve().then(() => f.waitForLoadState("load", { timeout: 3000 })), 3000, undefined).catch(() => {})));
      found = await this.frames();
    }
    const { ui5, webgui: wf, webdynpro: wd, unread } = found;
    await this.phases.time("tables", () => this.tablesLoaded(ui5));
    const head = [
      "FIORI",
      info.transaction ?? "",
      info.system ? `system ${info.system}${info.client ? `/${info.client}` : ""}` : info.client ? `client ${info.client}` : "",
      info.user ? `user ${info.user}` : "",
    ]
      .filter(Boolean)
      .join("  ");
    const parts: string[] = [head];
    for (const f of ui5) {
      // A frame whose page holds its script never answers (SAP-235): read for as long as an action waits, at most; then
      // the tab is known not to answer, and said so. A frame of another site, which runs apart, is said in the view.
      // The agent's view of the page, not a read for the server's own bookkeeping (the recorder's): it keeps the rows held.
      const plain = options.compact && !options.id && !options.page && !options.keep;
      const args = {
        compact: options.compact,
        ...(options.id ? { id: options.id } : options.page ? { page: true } : {}),
        ...(options.id && options.rows ? { rows: options.rows } : {}),
        ...(options.id && options.cols?.length ? { cols: options.cols } : {}),
        ...(plain && this.heldRows.length ? { held: this.heldRows } : {}),
      };
      const failed = (e: Error) => `[frame error] ${e.message.split("\n")[0]}`;
      let r = await this.phases.time("read", () =>
        f === this.page.mainFrame() ? this.ev(f)(ui5Look, args).catch((e: Error) => (e instanceof TabFrozen ? Promise.reject(e) : failed(e))) : this.quick(() => f.evaluate(ui5Look, args).catch(failed), this.answerMs(), "[frame error] the frame did not answer"),
      );
      // Rows of a grid table it does not draw: scrolled to and read, as on the other surfaces.
      if (options.id && options.rows && GRID_SHORT.test(r)) r = await this.gridRows(f, options as LookOptions & { id: string; rows: { from: number; to: number } }, r);
      // Rows of a growing list past the ones it has loaded (20 at a time): loaded, then read (SAP-172). Not for a read
      // that must leave the page as it is (asIs: the recorder's, between the guard's judgement and the act).
      else if (options.id && options.rows && !options.asIs && LOADED_SHORT.test(r)) r = await this.growRows(f, options as LookOptions & { id: string; rows: { from: number; to: number } }, r);
      if (r) parts.push(options.id ? r : await this.withPlain(f, r));
    }
    // The home page while the address names an app that has not opened: the header names the page shown.
    if (info.transaction && parts.some((x) => /^PAGE .*\(#Shell-home, the launchpad home: /.test(x))) parts[0] = head.replace(/^FIORI {2}\S+/, "FIORI  Shell-home");
    if (options.id) {
      // One control of a Web Dynpro app in the launchpad: read there, with its rows scrolled to.
      if (parts.length === 1)
        for (const f of wd) if (await webdynproHas(f, options.id)) return (await webdynproLookInFrame(f, { id: options.id, ...(options.rows ? { rows: options.rows } : {}) })) ?? "";
      // One control of a Web GUI app in the launchpad: read by the Web GUI reader, as in a Web GUI tab (rows scrolled to,
      // columns, the menu bar). Bench 2026-12-07: 16 "No control" answers on grids and table controls in the frame.
      if (parts.length === 1 && wf.length) {
        let miss: unknown;
        for (const f of wf) {
          try {
            return await webguiView(webguiSessionOf(f), options);
          } catch (e) {
            if (!(e instanceof ActionError) || !/^No control /.test(e.message)) throw e;
            miss ??= e;
          }
        }
        throw miss;
      }
      // One control: its lines only, also the part of it below the fold.
      if (parts.length === 1) throw await this.noControl(options.id, ui5);
      return parts.join("\n");
    }
    if (!ui5.length) {
      if ((await logonState(this.page, this.info.client)) === "expired") throw new ActionError(FIORI_LOGGED_OFF);
      parts.push("[SAPUI5 is not running in this tab: a logon page, or the app is still loading]");
    }
    for (const f of wf) {
      const r = await this.phases.time("read", () => webguiLookInFrame(f, options.compact).catch((e: Error) => `[Web GUI frame error] ${e.message.split("\n")[0]}`));
      if (r) parts.push(`${WEBGUI_MARK} (SAP GUI for HTML inside the launchpad; its ids are SAP GUI scripting ids, its actions those of Web GUI)\n${r.replace(/\s+$/, "")}`);
    }
    for (const f of wd) {
      const r = await this.phases.time("read", () => webdynproLookInFrame(f, { compact: options.compact }).catch((e: Error) => `[Web Dynpro frame error] ${e.message.split("\n")[0]}`));
      if (r) parts.push(`${WEBDYNPRO_MARK} (a Web Dynpro app inside the launchpad)\n${r.replace(/\s+$/, "")}`);
    }
    parts.push(...(await this.unreadNotes(unread, [...new Set([this.page.mainFrame(), ...ui5, ...wd])])));
    // A Web Dynpro app's line points to its frame's view only when that view is there.
    parts.splice(0, parts.length, ...framePointers(parts));
    const blank = blankPageNote(parts.slice(1));
    if (blank) parts.splice(1, parts.length - 1, ...parts.slice(1).map((p) => p.replace(/\s+$/, "")), blank);
    return parts.join("\n");
  }

  /** The part of a frame's view, with the page's text when it runs SAPUI5 but draws its content with controls of its own (#368). */
  private async withPlain(f: Frame, part: string): Promise<string> {
    if (!drawsItsOwn(part, f.url()) || (f !== this.page.mainFrame() && !(await frameShown(f)))) return part;
    const text = await this.phases.time("read", () => this.quickOf(f, () => f.evaluate(plainText, { max: PLAIN_MAX, ms: PLAIN_MS }).catch(() => undefined), PLAIN_MS + 2000, undefined));
    if (!text) return `${part.trimEnd()}\n${PLAIN_FAILED}`;
    if (text.w < FRAME_MIN.w || text.h < FRAME_MIN.h) return part;
    return `${part.trimEnd()}\n${plainPart(text, masker().on)}`;
  }

  /**
   * Tables on screen that are still loading, or that an object page's lazy section has not bound yet, read as empty
   * (bench 2026-12-08: three other methods took "No data" for the answer in MD-02/MD-04). A look waits for them,
   * TABLE_WAIT_MS at most; the view marks those still loading.
   */
  private async tablesLoaded(frames: Frame[]): Promise<void> {
    const until = Date.now() + TABLE_WAIT_MS;
    let waited = false;
    for (;;) {
      let left = 0;
      for (const f of frames) {
        const ids = await this.quick(() => f.evaluate(ui5TablesLoading).catch(() => [] as string[]), 2000, [] as string[]);
        left += Array.isArray(ids) ? ids.length : 0;
      }
      if (!left || Date.now() > until) break;
      waited = true;
      await this.page.waitForTimeout(250);
    }
    if (waited) await this.idle(3000);
  }

  /**
   * The rows of a growing list or responsive table (it loads 20 or so at a time, and more with its "More" button or a
   * scroll to its end) up to `rows.to`, ROW_CAP from `rows.from` at most: the next rows are asked for until those are
   * loaded or no more come, then read. Field test 2026-12-16: 4 of 10 Fiori runs read 20 rows, scrolled, read again.
   */
  private async growRows(f: Frame, options: LookOptions & { id: string; rows: { from: number; to: number } }, first: string): Promise<string> {
    const to = Math.min(options.rows.to, options.rows.from + ROW_CAP - 1);
    let r = first;
    for (let k = 0; k < 30; k++) {
      const m = LOADED_SHORT.exec(r);
      if (!m) break;
      const last = Number(m[1]);
      if (last >= Math.min(to, Number(m[2]) - 1)) break;
      const g = await this.ev(f)(ui5Control, { handle: options.id, op: "grow" } as ControlRequest).catch(unlessFrozen(null));
      if (g?.status !== "DONE") break;
      await this.idle(5000);
      // Idle does not see every load: a V4 model has no pending-request state, and a busy indicator shows only after a
      // delay (review of #228). The rows are read again until they have come, GROW_POLLS times 250 ms at most.
      let again = "";
      let now: RegExpExecArray | null = null;
      for (let p = 0; ; p++) {
        again = await this.ev(f)(ui5Look, { compact: options.compact, id: options.id, rows: { from: options.rows.from, to }, ...(options.cols?.length ? { cols: options.cols } : {}) }).catch(unlessFrozen(""));
        now = again ? LOADED_SHORT.exec(again) : null;
        if (!now || Number(now[1]) > last || p >= GROW_POLLS) break;
        await this.page.waitForTimeout(250);
      }
      if (!again) break;
      r = again;
      if (now && Number(now[1]) <= last) break;
    }
    // More than ROW_CAP rows asked for: ROW_CAP of them, read again when the first read held more; the rows past them
    // are loaded by the next read.
    if (options.rows.to > to && r === first) r = (await this.ev(f)(ui5Look, { compact: options.compact, id: options.id, rows: { from: options.rows.from, to }, ...(options.cols?.length ? { cols: options.cols } : {}) }).catch(unlessFrozen(""))) || r;
    const m = LOADED_SHORT.exec(r);
    if (options.rows.to > to && (!m || Number(m[1]) >= to)) {
      const lines = r.split("\n");
      lines.splice(lines[0]?.startsWith("PAGE ") ? 1 : 0, 0, `NOTE ${ROW_CAP} rows at most per read: {"id":"${options.id}","rows":"${to + 1}-${Math.min(options.rows.to, to + ROW_CAP)}"} loads and reads on.`);
      r = lines.join("\n");
    }
    return r;
  }

  /**
   * The rows of a grid table (sap.ui.table: it draws only the rows on screen) from `rows.from` to `rows.to`, ROW_CAP
   * at most: the table is scrolled to each part, read, and scrolled back to where it was. `first`: the read of the rows
   * on screen, with its NOTE that the others are not drawn.
   */
  private async gridRows(f: Frame, options: LookOptions & { id: string; rows: { from: number; to: number } }, first: string): Promise<string> {
    const shows = GRID_SHORT.exec(first);
    const was = Number(shows?.[1] ?? 0);
    const total = shows?.[3] !== undefined ? Number(shows[3]) : undefined;
    const from = options.rows.from;
    const capped = Math.min(options.rows.to, from + ROW_CAP - 1);
    const to = total !== undefined ? Math.min(capped, total - 1) : capped;
    const rows = new Map<number, string>();
    const extra: string[] = [];
    let page = "";
    let headLine = "";
    // Rows read after a scroll lose their id: a grid table's row ids are the slots it draws in ("rows-row0"), which
    // hold other rows once it is scrolled back. Such a row is scrolled to, then acted on as {"id":<table>,"row":n}.
    let scrolled = false;
    const take = (text: string) => {
      for (const l of text.split("\n")) {
        const m = /^ {2}row (\d+) #/.exec(l);
        if (m) {
          if (!rows.has(Number(m[1]))) rows.set(Number(m[1]), scrolled ? l.replace(/^( {2}row \d+) #\S+:/, "$1:") : l);
        }
        else if (/^ {2}row \d+ \(fixed at the bottom\)/.test(l)) {
          // A plain grid table's row fixed at the bottom is a row of its data: one of the range when it is in it.
          const n = Number(/row (\d+)/.exec(l)?.[1]);
          if (!rows.has(n)) rows.set(n, l);
        } else if (/^ {2}total #/.test(l)) {
          if (!extra.includes(l)) extra.push(l);
        } else if (l.startsWith("PAGE ")) page ||= l;
        else if (l && !l.startsWith(" ") && !l.startsWith("NOTE ")) headLine = l;
      }
    };
    take(first);
    const req = (how: number): ControlRequest => ({ handle: options.id, op: "scroll", how: String(how) });
    let moved = false;
    try {
      for (let k = 0; k < 40; k++) {
        let miss = -1;
        for (let n = from; n <= to; n++)
          if (!rows.has(n)) {
            miss = n;
            break;
          }
        if (miss < 0) break;
        const r = await this.ev(f)(ui5Control, req(miss)).catch(unlessFrozen(null));
        if (r?.status !== "DONE") break;
        moved = scrolled = true;
        await this.idle(5000);
        const before = rows.size;
        take(await this.ev(f)(ui5Look, { compact: options.compact, id: options.id, rows: { from: miss, to }, ...(options.cols?.length ? { cols: options.cols } : {}) }).catch(unlessFrozen("")));
        if (rows.size === before) break;
      }
    } finally {
      // Scrolled back where it was, unless the tab stopped answering (then nothing more is sent to it).
      if (moved && frozenAt(this.page) === undefined) {
        await this.ev(f)(ui5Control, req(was)).catch(() => null);
        await this.idle(5000);
      }
    }
    const got = [...rows.keys()].filter((n) => n >= from && n <= to).sort((a, b) => a - b);
    if (!got.length) return first;
    const lost = to - from + 1 - got.length;
    // The first read's notes on the columns asked for (SAP-173: "no column", "not displayed"), kept; its note on the
    // rows not drawn is the one this read answers.
    const notes: string[] = first.split("\n").filter((l) => l.startsWith("NOTE ") && !l.startsWith("NOTE rows "));
    if (lost > 0) notes.push(`NOTE ${lost} of rows ${from}-${to} could not be read: the table did not draw them.`);
    if (scrolled) notes.push(`NOTE rows without an id are not on screen: scroll to one first ({"do":"scroll","id":"${options.id}","to":n}), then act on it as {"id":"${options.id}","row":n}.`);
    if (options.rows.to > to && to === capped) notes.push(`NOTE ${ROW_CAP} rows at most per read: {"id":"${options.id}","rows":"${to + 1}-${Math.min(options.rows.to, to + ROW_CAP)}"} reads on.`);
    const headNow = headLine.replace(/, \d+ drawn/, "").replace(/; rows \d+-\d+ here\)$/, ")").replace(/\)$/, `; rows ${got[0]}-${got[got.length - 1]} here)`);
    return [page, ...notes, headNow, ...got.map((n) => rows.get(n) as string), ...extra].filter(Boolean).join("\n");
  }

  /**
   * The refusal of an id no frame has, with the ids of the screen closest to it (bench 2026-12-07: "No control" in 23
   * of 90 Fiori runs, mostly a part of a row's id: "__clone19" for ":ColumnListItem-__clone19").
   */
  protected async noControl(id: string, ui5: Frame[]): Promise<ActionError> {
    const handles: { id: string; type: string }[] = [];
    for (const f of ui5) handles.push(...viewHandles(await this.quick(() => f.evaluate(ui5Look, { compact: true }).catch(() => ""), 8000, "")));
    return noControl(id, closestFioriIds(handles, id));
  }

  screenshot(): Promise<Buffer> {
    return maskedScreenshotTab(this.page, () => this.look({ compact: false, keep: true }));
  }
}
