/**
 * The tab of a Fiori session: running a function in its page, which frames it has, and waiting until UI5 is done.
 */
import type { Frame, Page } from "playwright-core";
import { type ChromeTab } from "../browser/chrome.js";
import { isWebdynproUrl, isWebguiUrl } from "../browser/classify.js";
import { within } from "../browser/tab.js";
import { ActionError, type Assessment, type SessionInfo } from "../../core/types.js";
import { originOf, startGuiTcodes } from "../../guard/guard.js";
import { Phases } from "../../core/phases.js";
import { webguiSystemInFrame, webguiTransactionInFrame } from "../webgui/index.js";
import { answerWithin, FROZEN_NEXT, frozenAt, frozenFor, frozenText, inputNotPerformed, inputReached, markFrozen, MIN_ANSWER_MS, notFrozen, SentAnswer, TabFrozen, tabAnswers, unlessFrozen } from "../browser/frozen.js";
import { webdynproAppInFrame, webdynproSystemInFrame } from "../webdynpro/index.js";
import { ui5Settle } from "./watch.js";
import { ui5PopupOpen } from "./page/popups.js";
import { ui5Info, type Ui5Info } from "./page/shell.js";
import { ui5Idle } from "./page/idle.js";
import { sapRequests } from "./requests.js";
import { sessionOf, targetApp, currentTarget, logonState, FIORI_LOGGED_OFF } from "./session.js";
import { REACH_AGAIN_MS, REACH_MS, outOfReach, frameShown, FRAME_MIN } from "./frames.js";

/** After UI5 is idle by its autowaiter: how long nothing may move on the page (ui5Settle), and the longest such wait. */
const SETTLE_QUIET_MS = 40;

const SETTLE_MAX_MS = 1000;

/** The fixed wait after UI5 is idle when the autowaiter did not say so (its busy state alone), or the page cannot tell. */
export const SETTLE_FIXED_MS = 300;

export interface FioriOptions {
  /** Use RecordReplay.waitForUI5 to know when the page is idle (default), or only UI5's busy state. */
  recordReplay: boolean;
  idleTimeoutMs: number;
  /** Say what UI5's autowaiter waited on when a wait was long (SAP_TIMINGS=on): in the timing line, not the answer. */
  diagnose?: boolean;
}

/** A Fiori tab: its frames, what is asked of them and given to them, and the wait until they are idle. */
export abstract class FioriPage {
  info: SessionInfo;
  protected page: Page;
  protected recordReplay: boolean;
  /** waitForUI5 ran out while the page showed no busy sign, this many times in a row. */
  private rrMisses = 0;
  /** When the last idle wait ended. */
  protected idleAt = 0;
  /** Where the time went (SAP-6): `timing`. */
  protected phases = new Phases();
  /**
   * The address when the action running began, and whether it went to a Web GUI or Web Dynpro frame: either way
   * another app's frame may still come after UI5 is idle, and the wait after it stays the fixed one (settle).
   */
  protected actAt: string | undefined;
  protected actInFrame = false;
  /** The last settle left the fixed SETTLE_FIXED_MS out (the autowaiter said idle and nothing moved). */
  protected settledFast = false;
  /**
   * For how long the page's hold after an action alone kept the last wait going (ui5Idle's sayHeld): UI5 had nothing
   * to wait for in that time. Of several UI5 frames, the shortest; 0 after a wait that work ended.
   */
  protected heldMs = 0;

  /** The least time a read of the page or an input to it is given before the tab counts as not answering (answerMs): tests shorten it. */
  minAnswerMs = MIN_ANSWER_MS;
  /** The wait of the action running: its "timeout" when it gives one, else the idle wait. */
  protected waitMs: number;
  /**
   * The action running, for its answer when the tab stops answering (SAP-235): its label, whether the page was given
   * anything (an input, or a page function that acts), the requests to SAP counted when it was (sapRequests), and
   * whether an input that ran out of its own time had reached the page (inputReached).
   */
  protected acting: { label: string; given: boolean; sent: number; reached?: boolean; frame?: Frame } | undefined;

  constructor(
    protected tab: ChromeTab,
    info: SessionInfo,
    protected n: number,
    protected options: FioriOptions,
  ) {
    this.info = info;
    this.page = tab.page;
    this.recordReplay = options.recordReplay;
    this.waitMs = options.idleTimeoutMs;
  }

  // ---- a tab that does not answer (SAP-235)

  /** How long a read of the page or an input to it may take before the tab counts as not answering: the action's wait, minAnswerMs at least. */
  protected answerMs(): number {
    return Math.max(this.waitMs, this.minAnswerMs);
  }

  /**
   * Frame `f` is given input, or a page function that acts, for the action running: from here SAP may have the step.
   * The frame given it is the one whose silence says the tab does not answer (idle).
   */
  private gave(f: Frame = this.page.mainFrame()): void {
    if (!this.acting) return;
    this.acting.frame = f;
    if (!this.acting.given) Object.assign(this.acting, { given: true, sent: sapRequests(this.page) });
  }

  /** Has a request that may change data left for SAP since the action running gave the page its input? */
  protected requested(): boolean {
    return !!this.acting?.given && sapRequests(this.page) > this.acting.sent;
  }

  /**
   * `f.evaluate`, within answerMs: TabFrozen when the page does not answer in that time. Never sent to a tab known not
   * to answer: it would run when the tab answers again, and a page function may act in the page.
   */
  protected ev(f: Frame): Frame["evaluate"] {
    return ((fn: never, arg?: never) => {
      const since = frozenAt(this.page);
      if (since !== undefined) return Promise.reject(new TabFrozen(since));
      return answerWithin(this.page, f.evaluate(fn, arg), f, this.answerMs());
    }) as Frame["evaluate"];
  }

  /** A read of frame `f` through Playwright (a locator's count or texts), within answerMs; never on a tab known not to answer. */
  protected read<T>(f: Frame, run: () => Promise<T>): Promise<T> {
    const since = frozenAt(this.page);
    if (since !== undefined) return Promise.reject(new TabFrozen(since));
    return answerWithin(this.page, Promise.resolve().then(run), f, this.answerMs());
  }

  /**
   * An input to frame `f` (a click, keys, text, or a page function that acts), within answerMs. Never to a tab known not
   * to answer: the browser would hold it and give it to the page when it answers again, a second Save.
   */
  protected give<T>(f: Frame, run: () => Promise<T>, kind?: "click" | "fill"): Promise<T> {
    const since = frozenAt(this.page);
    if (since !== undefined) return Promise.reject(new TabFrozen(since));
    const a = this.acting;
    const before = a?.given;
    this.gave(f);
    const p = Promise.resolve()
      .then(run)
      .catch((e: unknown) => {
        if (a && inputReached(e)) a.reached = true;
        // A click or fill Playwright gave up before it performed it (a control covered or not editable, a page held
        // before it): not given.
        else if (a && kind && !before && inputNotPerformed(e, kind)) a.given = false;
        throw e;
      });
    return answerWithin(this.page, p, f, this.answerMs());
  }

  /** A short read: `otherwise` when the page does not answer within `ms` (that marks nothing); never on a tab known not to answer. */
  protected quick<T>(read: () => Promise<T>, ms: number, otherwise: T): Promise<T> {
    const since = frozenAt(this.page);
    if (since !== undefined) return Promise.reject(new TabFrozen(since));
    return within(Promise.resolve().then(read), ms, otherwise);
  }

  /**
   * An action's failure as it is; on a tab that stopped answering, what was sent and what to do instead (SAP-235). An
   * answer of a frame's own surface that says so already (SentAnswer) is passed on.
   */
  protected sentOrNot(e: unknown): unknown {
    if (e instanceof SentAnswer || !this.acting) return e;
    const since = e instanceof TabFrozen ? e.since : frozenAt(this.page);
    if (since === undefined) return e;
    return new SentAnswer(frozenText(this.acting.label, since, this.acting.given, this.requested(), false));
  }

  /** An answer about a step a Web GUI or Web Dynpro frame took, after which the tab stopped answering: both said. */
  protected thenFrozen(note: string, since: number): SentAnswer {
    return new SentAnswer(`${note.split("\n")[0]}; then the tab stopped answering (no answer for ${frozenFor(since)} s). If it saves, posts or changes a draft, it may have saved: do not send it again. ${FROZEN_NEXT}`);
  }

  /** The idle wait after a frame's own step: when the tab stopped answering, when it did; else undefined. */
  protected idleAfterFrame(): Promise<number | undefined> {
    return this.idle().then(
      () => frozenAt(this.page),
      (e: unknown) => {
        if (e instanceof TabFrozen) return e.since;
        throw e;
      },
    );
  }

  refresh(): Promise<SessionInfo> {
    return this.phases.time("info", () => this.refreshNow());
  }

  private async refreshNow(): Promise<SessionInfo> {
    // A tab known not to answer is asked once, briefly; while it does not, its last facts stand (look and act say so).
    if (frozenAt(this.page) !== undefined && (await tabAnswers(this.page).then(() => false, () => true))) return this.info;
    // A launchpad whose page does not answer its first read in 8 s holds its script: known as such from here on.
    const asking = Date.now();
    const read = await within(this.page.mainFrame().evaluate(ui5Info).then((x): Ui5Info | null => x ?? null, (): null => null), 8000, undefined);
    if (read === undefined) {
      markFrozen(this.page, asking, this.page.mainFrame());
      return this.info;
    }
    const i: Ui5Info = read ?? { ui5: false, launchpad: false, title: "", sources: {} };
    // A launchpad that names no system (a cloud launchpad, allowed by its origin): the systems its apps run on, for SAP_ALLOW_SYSTEMS.
    // With SAP_WRITE_SYSTEMS (readsInner) also in one that names its system: a write in an app's frame goes to the app's system.
    const inner = i.system && !this.readsInner ? undefined : await this.innerSystems();
    // A tab whose page does not answer gives no title either (SAP-235).
    this.info = sessionOf({ id: this.tab.id, title: await within(this.page.title(), 3000, this.tab.title), url: this.page.url() }, this.n, i, await this.guiTransaction(), await this.wdaApplication(), inner, this.readsInner);
    return this.info;
  }

  /**
   * The apps in the launchpad's frames (sessionOf's `inner`): each shown Web GUI and Web Dynpro frame, and each UI5
   * frame of another origin, by the system it names, else by its origin. The frames could not be listed: one entry
   * with neither, which SAP_ALLOW_SYSTEMS refuses (guard.ts systemRefusal). Never throws.
   */
  private async innerSystems(): Promise<NonNullable<SessionInfo["inner"]>> {
    try {
      const { ui5, webgui, webdynpro, unread } = await this.frames();
      const top = this.page.mainFrame();
      const here = originOf({ url: top.url() });
      const out: NonNullable<SessionInfo["inner"]> = [];
      const add = async (f: Frame, read: (f: Frame) => Promise<{ system?: string; client?: string } | undefined>) => {
        const id = await read(f).catch(() => undefined);
        const origin = originOf({ url: f.url() });
        out.push(id?.system ? { system: id.system, ...(id.client ? { client: id.client } : {}) } : origin ? { origin } : {});
      };
      for (const f of webgui) await add(f, webguiSystemInFrame);
      for (const f of webdynpro) await add(f, webdynproSystemInFrame);
      for (const f of ui5) if (f !== top && originOf({ url: f.url() }) !== here) await add(f, (x) => within(x.evaluate(ui5Info), 8000, undefined));
      if (this.readsInner) {
        // SAP_WRITE_SYSTEMS: a shown frame the server does not read (a BSP app, one that did not answer) at another
        // origin is judged by that origin; at the launchpad's own, as the launchpad. And the app on screen by where
        // the launchpad starts it: a system alias or another origin is not the launchpad's system (a hub).
        for (const f of unread) {
          const origin = originOf({ url: f.url() });
          if (origin && origin !== here) out.push({ origin, unread: true });
        }
        const to = targetApp(await within(top.evaluate(currentTarget).catch(() => null), 3000, null), top.url());
        if (to?.alias || to?.origin) out.push(to);
      }
      return out;
    } catch {
      return [{}];
    }
  }

  /**
   * SAP_ALLOW_SYSTEMS once more, right before an action goes to an app's frame, in a launchpad that names no system: the
   * app may have come since the session was checked (one opened on another system just before). Set by the registry
   * while a list is set (session/registry.ts); undefined otherwise.
   */
  systemCheck: ((info: SessionInfo) => string | undefined) | undefined = undefined;

  /**
   * SAP_WRITE_SYSTEMS is set: the session's facts name the systems of the apps in the launchpad's frames (`inner`) also
   * when the launchpad names its own, so the write list judges the system a write in a frame goes to (a hub launchpad
   * runs its Web GUI apps on a back end). Set by the registry (session/registry.ts).
   */
  readsInner = false;

  protected async checkedFrame(): Promise<void> {
    if (!this.systemCheck || this.info.system) return;
    const why = this.systemCheck(await this.refresh());
    if (why) throw new ActionError(why);
  }

  /** The application the Web Dynpro app on screen runs (sessionOf's `wda`): the first shown Web Dynpro frame that names one. Never throws. */
  private async wdaApplication(): Promise<string | undefined> {
    try {
      for (const f of (await this.frames()).webdynpro) {
        const a = await webdynproAppInFrame(f);
        if (a) return a;
      }
    } catch {
      /* the frames changed while read */
    }
    return undefined;
  }

  /**
   * The transaction the Web GUI app on screen runs (sessionOf's `gui`): the first shown Web GUI frame that names one,
   * known by what it holds, whatever path serves it (an ICF alias) and whatever intent opened it. Never throws.
   */
  private async guiTransaction(): Promise<string | undefined> {
    try {
      for (const f of (await this.frames()).webgui) {
        const t = await webguiTransactionInFrame(f);
        if (t) return t;
      }
    } catch {
      /* the frames changed while read: the address says it (sessionOf) */
    }
    return undefined;
  }

  /**
   * Refuses an action that is not a read while the tab's address starts more than one transaction (two
   * sap-ui2-tcode values that differ, also escaped, or one that does not decode) and no Web GUI frame says which one
   * runs: the transaction lists cannot be checked.
   */
  protected async refuseUnsureStart(a: Assessment): Promise<Assessment> {
    if (a.risk === "read") return a;
    const url = this.page.url();
    const hash = url.indexOf("#");
    if (hash < 0) return a;
    const t = startGuiTcodes(url.slice(hash));
    if (t && new Set(t.map((x) => x.toUpperCase())).size <= 1) return a;
    if (await this.guiTransaction()) return a;
    throw new ActionError(
      `This tab's address starts ${t ? `more than one transaction (${t.join(", ")})` : "a transaction that cannot be read"}, and the Web GUI app has not said which one runs, so SAP_ALLOW_TCODES and SAP_BLOCK_TCODES cannot be checked. Wait until the app has loaded (sap_look), or open it again with one sap-ui2-tcode value.`,
    );
  }

  // ---- frames

  /** Frames no answer can come from (outOfReach), as last asked. */
  protected readonly apart = new WeakSet<Frame>();

  /** An answer of frame `f` within `ms`, else `otherwise`; not waited for from a frame out of reach. */
  private async fromFrame<T>(f: Frame, answer: Promise<T>, ms: number, otherwise: T): Promise<T> {
    if (f === this.page.mainFrame()) return within(answer, ms, otherwise);
    const none = Symbol("no answer");
    const first = Math.min(ms, this.apart.has(f) ? REACH_AGAIN_MS : REACH_MS);
    const r = await within<T | typeof none>(answer, first, none);
    if (r !== none) {
      this.apart.delete(f);
      return r as T;
    }
    if (await outOfReach(f)) {
      this.apart.add(f);
      return otherwise;
    }
    this.apart.delete(f);
    return ms > first ? within(answer, ms - first, otherwise) : otherwise;
  }

  /** quick, of one frame (fromFrame). */
  protected quickOf<T>(f: Frame, read: () => Promise<T>, ms: number, otherwise: T): Promise<T> {
    const since = frozenAt(this.page);
    if (since !== undefined) return Promise.reject(new TabFrozen(since));
    return this.fromFrame(f, Promise.resolve().then(read), ms, otherwise);
  }

  /**
   * Does this page draw a frame Playwright does not list? One whose shared address sent the browser on to a site that is
   * not shared (a single sign-on): the extension let go of it before it had a page, and nothing else tells of it.
   */
  protected async unlisted(parent: Frame): Promise<boolean> {
    const drawn = "iframe";
    const closed = await parent.evaluate(
      ([q, w, h]) =>
        [...document.querySelectorAll<HTMLIFrameElement>(q as string)].flatMap((e, i) => {
          const r = e.getBoundingClientRect();
          return e.contentDocument === null && r.width >= (w as number) && r.height >= (h as number) && getComputedStyle(e).visibility !== "hidden" ? [i] : [];
        }),
      [drawn, FRAME_MIN.w, FRAME_MIN.h],
    );
    if (!Array.isArray(closed) || !closed.length) return false;
    const all = await parent.$$(drawn);
    for (const i of closed) if (all[i] && !(await all[i].contentFrame())) return true;
    return false;
  }

  protected frames(): Promise<{ ui5: Frame[]; webgui: Frame[]; webdynpro: Frame[]; unread: Frame[]; silent: number }> {
    return this.phases.time("frames", () => this.framesNow());
  }

  protected async framesNow(): Promise<{ ui5: Frame[]; webgui: Frame[]; webdynpro: Frame[]; unread: Frame[]; silent: number }> {
    const ui5: Frame[] = [];
    const webguiFrames: Frame[] = [];
    /** Drawn frames of a Web Dynpro app in the launchpad: read and judged by the Web Dynpro driver. */
    const webdynpro: Frame[] = [];
    /** Drawn frames that are none of these (a BSP or any other page in the launchpad) or did not answer. Nothing in them is read or acted on; a look names them (unreadNotes). */
    const unread: Frame[] = [];
    let silent = 0;
    for (const f of this.page.frames()) {
      if (f.isDetached()) continue;
      const top = f === this.page.mainFrame();
      const kind = await this.quickOf(
        f,
        () => f.evaluate(() => {
          const w = window as unknown as { sap?: { ui?: { getCore?: unknown } } };
          // SAP GUI for HTML: Lightspeed ([lsdata]) with Web GUI's own system information or command field, as
          // classify.ts readSigns. Web Dynpro draws with Lightspeed too: its own hidden fields, and none of Web GUI's.
          // Lightspeed alone is drawn by BSP (HTMLB) and others too: such a frame is not read.
          if (w.sap?.ui?.getCore) return "ui5";
          if (!document.querySelector("[lsdata]")) return "";
          const gui = !!document.querySelector("[id^='sysInfoAreaMenuItemSAPITS_']") || !!document.getElementById("ToolbarOkCode");
          if (gui) return "webgui";
          return document.getElementById("fesrAppName") || document.getElementById("sap-wd-secure-id") ? "webdynpro" : "";
        }).catch(() => ""),
        5000,
        "silent" as string,
      );
      if (kind === "silent") silent++;
      // Its address is the one it had before: what it was then says nothing.
      if (!top && this.apart.has(f)) {
        if (await frameShown(f)) unread.push(f);
        continue;
      }
      // Web Dynpro ABAP draws with Lightspeed too ([lsdata]), but it is no SAP GUI screen: the Web GUI reader would
      // find none in it and its judge would rate a key there blind (live 2026-12-05: Enter in the MDG inbox, navigate).
      if (!top && !isWebguiUrl(f.url()) && (isWebdynproUrl(f.url()) || kind === "webdynpro")) {
        if (await frameShown(f)) webdynpro.push(f);
      } else if (!top && (isWebguiUrl(f.url()) || kind === "webgui")) {
        // The launchpad keeps the frame of a Web GUI app it left, hidden: that screen is not on screen, and no key may go to it.
        if (await frameShown(f)) webguiFrames.push(f);
      } else if (kind === "ui5") ui5.push(f);
      // Neither UI5, Web GUI nor Web Dynpro, or silent (a Web Dynpro app mid round trip at another address): what a key does there is not known.
      else if (!top && (kind === "" || kind === "silent") && (await frameShown(f))) unread.push(f);
    }
    return { ui5, webgui: webguiFrames, webdynpro, unread, silent };
  }

  // ---- idle

  /**
   * Waits until every UI5 frame is idle and frames that are loading have loaded. `atOnce`: the session did nothing to
   * the page since its last wait (a look's wait), so UI5 is asked at once (ui5Idle's atOnce).
   */
  protected async idle(timeoutMs = this.options.idleTimeoutMs, atOnce = false): Promise<string> {
    let why = "";
    const note = await this.phases.time(
      "idle",
      async () => {
        const r = await this.idleNow(timeoutMs, atOnce);
        // What the autowaiter waited on (diagnose) goes to the timing line, not to the answer.
        const at = r.indexOf(" [waited on ");
        if (at < 0) return r;
        why = r.slice(at + 1);
        return r.slice(0, at);
      },
      (r) => `${/^idle \(([^,]*), (\d+ ms)/.exec(r)?.slice(1).join(" ") ?? r.slice(0, 40)}${this.heldMs ? ` [held ${this.heldMs} ms]` : ""}${why ? ` ${why}` : ""}`,
    );
    return note;
  }

  private async idleNow(timeoutMs: number, atOnce: boolean): Promise<string> {
    const t0 = Date.now();
    let note = "";
    for (let round = 0; round < 3; round++) {
      // A click may have started a page load (logon, a reload): let the new document come up.
      await this.page.waitForLoadState("domcontentloaded", { timeout: Math.max(1000, timeoutMs - (Date.now() - t0)) }).catch(() => {});
      const before = this.page.frames().length;
      /** The UI5 frames, and whether UI5's autowaiter said each was idle (then animations alone are waited for). */
      const ui5: Frame[] = [];
      let byAutowaiter = true;
      /** For how long the hold alone kept each UI5 frame's wait going, the shortest (heldMs). */
      let held = Number.POSITIVE_INFINITY;
      for (const f of this.page.frames()) {
        if (f.isDetached()) continue;
        // Nothing is asked of a tab known not to answer: the wait ends there (SAP-235).
        notFrozen(this.page);
        const left = Math.max(1500, timeoutMs - (Date.now() - t0));
        // ui5Idle answers within `left`; a frame whose page holds its script never does (a Save that waits for SAP,
        // SAP-235). Given the action's wait at least: a page drawing SAP's answer is slow, not frozen.
        const asking = Date.now();
        const asked = f.evaluate(ui5Idle, { timeoutMs: left, recordReplay: this.recordReplay, sayHeld: true, ...(this.options.diagnose ? { diagnose: true } : {}), ...(atOnce ? { atOnce: true } : {}) }).catch((e: Error) => `frame changed (${e.message.split("\n")[0]?.slice(0, 60)})`);
        const answer = await this.fromFrame(f, asked, Math.max(left + 5000, this.answerMs()), "the page did not answer");
        // A frame no answer can come from is not waited for, nor said here: a look names it.
        if (this.apart.has(f)) continue;
        // What the page says of its hold (sayHeld) is for a press's watch of the address, not for the note.
        const said = /^(idle \([^()]*\)) \[held (\d+) ms\]/.exec(answer);
        const r = said ? `${said[1]}${answer.slice(said[0].length)}` : answer;
        if (r !== "no UI5") held = Math.min(held, Number(said?.[2] ?? 0));
        if (r === "the page did not answer") {
          // The launchpad's own page, or the frame the action gave its input (an app of another site, which runs
          // apart): the tab is known not to answer, and the wait says so. Another frame is left out.
          if (f === this.page.mainFrame() || f === this.acting?.frame) {
            markFrozen(this.page, asking, f);
            throw new TabFrozen(frozenAt(this.page) ?? asking);
          }
          note = r;
          continue;
        }
        if (r === "no UI5") {
          if (f !== this.page.mainFrame()) await f.waitForLoadState("load", { timeout: Math.min(left, 20_000) }).catch(() => {});
          continue;
        }
        ui5.push(f);
        if (!/^idle \((?:waitForUI5|requests and busy state), /.test(r)) byAutowaiter = false;
        note = r;
        if (r.includes("UI5 still waits on") && r.startsWith("idle")) {
          // The autowaiter saw work the page never finishes (a poll, a socket): after two such waits, trust the busy state alone.
          if (++this.rrMisses >= 2) this.recordReplay = false;
        } else if (r.startsWith("idle")) this.rrMisses = 0;
      }
      this.heldMs = Number.isFinite(held) ? held : 0;
      // Animations (a dialog opening, a page sliding in) end a moment after the model settles.
      await this.settle(ui5, byAutowaiter);
      if (!note.startsWith("frame changed") && this.page.frames().length === before) break;
    }
    this.idleAt = Date.now();
    // A launchpad whose logon expired looks busy: its OData requests never come back (live 2026-11-20, an agent
    // spent 5 minutes on it). When a wait ran out, SAP is asked once whether this tab is still logged on.
    if ((note.startsWith("busy:") || note.includes("UI5 still waits on")) && (await logonState(this.page, this.info.client)) === "expired") throw new ActionError(FIORI_LOGGED_OFF);
    return note || "no UI5";
  }

  /**
   * The wait after UI5 is idle, for animations (a dialog opening, a page sliding in) and for the frame of an app the
   * launchpad starts (idle's frame count). Once UI5's autowaiter said each UI5 frame was idle (it waits for timers,
   * promises, requests and navigation), and the action running kept its address and its UI5 frames: only while
   * something still moves there (ui5Settle: SETTLE_QUIET_MS with nothing moving, SETTLE_MAX_MS at most). Otherwise,
   * or when a frame cannot tell, the fixed SETTLE_FIXED_MS as before.
   */
  private async settle(ui5: Frame[], byAutowaiter: boolean): Promise<void> {
    await this.phases.time("settle", async () => {
      // An action that moved the address (an app opened, Back) or went to an app's frame: a new frame may come later.
      const moved = this.actInFrame || (this.actAt !== undefined && this.page.url() !== this.actAt);
      if (byAutowaiter && ui5.length && !moved) {
        let told = true;
        for (const f of ui5) {
          const ms = await this.quick(() => f.evaluate(ui5Settle, { maxMs: SETTLE_MAX_MS, quietMs: SETTLE_QUIET_MS }).catch(() => -1), SETTLE_MAX_MS + 1000, -1);
          if (typeof ms !== "number" || ms < 0) told = false;
        }
        if (told) {
          this.settledFast = true;
          return;
        }
      }
      this.settledFast = false;
      await this.page.waitForTimeout(SETTLE_FIXED_MS);
    });
  }

  /** The frames of the tab now, in order. */
  protected liveFrames(): Frame[] {
    return this.page.frames().filter((f) => !f.isDetached());
  }

  protected async popupOpen(ui5: Frame[]): Promise<boolean> {
    for (const f of ui5) if (await this.ev(f)(ui5PopupOpen).catch(unlessFrozen(false))) return true;
    return false;
  }

  /** Where the time of the calls since `since` went, by phase (SAP_TIMINGS=on, or "timing":true). */
  timing(since?: number): string | undefined {
    return this.phases.text(since);
  }
}
