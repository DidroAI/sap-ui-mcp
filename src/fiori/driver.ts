/**
 * The Fiori driver: one Chrome tab where SAPUI5 runs (a launchpad or a
 * stand-alone app), read and driven through the UI5 controls.
 *
 * - look: the UI5 reader in every frame with UI5; a Web GUI app the launchpad
 *   shows in an iframe is read by the Web GUI reader and added below a
 *   `WEBGUI FRAME` line; a Web Dynpro app, by the Web Dynpro driver below a
 *   `WEBDYNPRO FRAME` line, and a key with the focus in it is judged there.
 * - act: the control is found by its UI5 id, then clicked or typed into with
 *   real input events on its DOM element; only dropdown entries and scrolling
 *   go through the control's API. An id that no UI5 frame knows goes to the
 *   Web GUI frame.
 * - idle: UI5's own state (see ui5Idle), after every action and before a look; then, once UI5's autowaiter said so,
 *   only as long as an animation still moves the page (ui5Settle), else a fixed 300 ms.
 * - a look on a page that has not changed since the last read gives that read again, without waiting or reading the
 *   page anew (pageWatch: its DOM, fields, address, size and requests; checked right before it is given).
 */
import type { ElementHandle, Dialog, Frame, Page } from "playwright-core";
import { type ChromeTab } from "../browser/chrome.js";
import { isWebdynproUrl, isWebguiUrl } from "../browser/classify.js";
import { odataGetInTab } from "../browser/odata.js";
import { within } from "../browser/tab.js";
import { maskedScreenshotTab } from "../browser/mask.js";
import { windowCheck, windowNote } from "../browser/window.js";
import { ONE_LINE_NOTE, oneLine, type WdaAddress, wdaOfAddress, writtenTransactionOf, writtenWdaNameOf } from "../core/action.js";
import { withEditing } from "../core/assess-helpers.js";
import { type Action, ActionError, AppsListed, NotRun, type AssessOptions, type Assessment, type Driver, type LookOptions, type ODataAnswer, type ODataBinding, type ObservedStep, type PersonWatcher, type Risk, type SessionInfo } from "../core/types.js";
import { isFresh, orAppOf, originOf, startGuiTcodes } from "../core/guard.js";
import { Phases } from "../core/phases.js";
import { ROW_CAP } from "../core/reads.js";
import { wantsOn } from "../core/tick.js";
import { webguiActInFrame, webguiAssessInFrame, webguiLookInFrame, webguiSessionOf, webguiSystemInFrame, webguiTransactionInFrame, webguiView } from "../webgui/index.js";
import { actionLabel, answerWithin, FROZEN_NEXT, frozenAt, frozenFor, frozenText, inputNotPerformed, inputReached, markFrozen, MIN_ANSWER_MS, notFrozen, reachedLateText, SentAnswer, TabFrozen, tabAnswers, takenLateText, unlessFrozen } from "../browser/frozen.js";
import { LOGON_REFUSAL } from "../core/words.js";
import { webdynproActInFrame, webdynproAppInFrame, webdynproAssessInFrame, webdynproHas, webdynproLookInFrame, webdynproPopupInFrame, webdynproSystemInFrame } from "../webdynpro/index.js";
import { type AddressObject, addressObject, type DeepLink, ui5DeepLink, ui5FilterList, ui5Landed, ui5ObjectShown } from "./deeplink.js";
import { appOf, assessAction, assessColumns, closestFioriIds, draftChange, fioriTreeHow, intentOf, type KeyContext, keyText, makesDraft, noControl, popupInTheWay, QUICK_VIEW_RULE, SAVES_SETTINGS_RULE, SMART_LINK_RULE, severalControls, targetWrites, viewHandles } from "./risk.js";
import { masker } from "../core/mask.js";
import { ui5Binding } from "./binding.js";
import { drawsItsOwn, PLAIN_MAX, plainPart, plainText } from "./plain.js";
import { FioriPersonWatch, type PageEvent, type PageNotes, ui5PersonEvents } from "./person.js";
import { pageWatch, ui5Settle } from "./watch.js";
import { keyOf } from "../core/web-keys.js";
import { type BoundDraft, ui5Draft, ui5EditState, ui5HoldDirect, ui5Editing } from "./page/draft.js";
import { type ColumnSettings, type ControlFacts, type ControlRequest, type ControlResult, TARGET_ATTR } from "./page/types.js";
import { companionTour, ui5CloseScanner, ui5InTopPopup, ui5PopupOpen } from "./page/popups.js";
import { ui5Back, ui5Info, type Ui5Info, ui5Logon, ui5Open, ui5CurrentApp, type CurrentApp } from "./page/shell.js";
import { ui5Control, ui5SectionPlace } from "./page/control.js";
import { ui5Idle, ui5TablesLoading } from "./page/idle.js";
import { ui5Look } from "./page/look.js";
import { sapRequests, originOfUrl } from "./requests.js";
import { sessionOf, targetApp, currentTarget, logonState, FIORI_LOGGED_OFF } from "./session.js";
import { REACH_AGAIN_MS, REACH_MS, outOfReach, frameShown, FRAME_MIN, unreadFrameNote, framePointers, focusIn, WEBGUI_MARK, WEBDYNPRO_MARK } from "./frames.js";
import { blankPageNote, withoutKey, CONFIG_HELP, closest, appsText, OPEN_HELP, NOT_LISTED, notOpened, NO_TCODE, fioriIntentOfOkcode, HOME_INTENT, WDA_INPUT, DIALOG_GRACE_MS, wdaKeyNote, STUCK, NO_TRANSACTION, openDialogText, missedAnswer, type Landed, notationOfCodes, route } from "./open.js";
import { type OnScreenDraft, draftParts, leftDraftNote } from "./drafts.js";
import { ui5Apps, type LaunchpadApp } from "./page/apps.js";
import { columnsAsked, columnsRefusal, SETTINGS_DIALOG_MS, SETTINGS_POLL_MS, pickColumns, MAX_COLUMNS } from "./columns.js";
import { ui5RowOf, type RowOf } from "./page/rows.js";
import { tabsOpenedBy, newTabsNote } from "./tabs.js";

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
/** Actions only SAP GUI screens have: they go to the Web GUI frame. */
const WEBGUI_ONLY = new Set(["okcode", "tree", "grid", "toolbar"]);
/** After UI5 is idle by its autowaiter: how long nothing may move on the page (ui5Settle), and the longest such wait. */
const SETTLE_QUIET_MS = 40;
const SETTLE_MAX_MS = 1000;
/** The fixed wait after UI5 is idle when the autowaiter did not say so (its busy state alone), or the page cannot tell. */
const SETTLE_FIXED_MS = 300;
/** Actions that may name a table and a row of it ("row"): they act on the row (`onRow`). */
/** How long a look waits for tables on screen that are still loading or not bound yet (ui5TablesLoading), at most. */
const TABLE_WAIT_MS = 3000;
/** A smart field that has drawn no input, brought into view: asked again this often, up to 3 s (SAP-220, rel084 MD-05). */
const UNDRAWN_STEP_MS = 300;
const UNDRAWN_TRIES = 10;
const ROW_VERBS = new Set(["select", "press", "click", "dblclick", "check", "tree"]);
/** Shared action names -> what the UI5 reader does with the control. */
const OPS: Record<string, ControlRequest["op"]> = {
  set: "fill",
  fill: "fill",
  press: "click",
  click: "click",
  dblclick: "dblclick",
  double: "dblclick",
  select: "select",
  check: "check",
  combo: "combo",
  f4: "f4",
  focus: "focus",
  scroll: "scroll",
};

/** An action of the server's not sent: during a person recording, the person acted in the tab after it was judged. */
const PERSON_ACTED = "the user acted in the tab after it was judged (recorded as their step). Read the screen below; send it again only if it is still what you want here";

const KEY_HELP = "Fiori keys: Enter, Space, Escape, Tab, Shift+Tab, F4, Delete, Backspace, ArrowDown, ArrowUp, ArrowLeft, ArrowRight, PageDown, PageUp, Home, End, Back, Control+S, Control+Enter (or SAP GUI's 0, 3, 4, 11, 12).";
const unknownKey = (action: Action) => new ActionError(`Unknown key ${JSON.stringify(action.key ?? action.value ?? "")}. ${KEY_HELP}`);

/** A control whose press leaves the page: the launchpad's back and home buttons. */
const LEAVES_PAGE = /(?:^|[-:])(backBtn|homeBtn|shell-header-logo)$/;
/**
 * A list's Create button (Fiori elements, by its id, in any logon language): it opens a new draft's page, whose address
 * is set in steps. Not inside an object page: there it is a table's inline creation, a row added in place.
 */
const CREATES = /(?:^|[-:#\s])(?:addEntry|StandardAction::Create)(?:\s|$)/;
/** How long the address must stay the same after a press for its route to count as settled. */
const ROUTE_QUIET_MS = 700;
/** How long a Create button's route is waited for to begin. */
const ROUTE_START_MS = 3000;
/** The longest wait for a route to settle. */
const ROUTE_MAX_MS = 10_000;
/** A change token of a frame that can be compared (pageWatch): not "" (nothing watches there) nor "busy". */
const isMark = (m: string) => m !== "" && m !== "busy";
export const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/** The launchpad app of an address: "#SalesOrder-manage" of "#SalesOrder-manage&/SalesOrder('1')". */
const appIn = (hash: string) => /#[A-Za-z0-9_]+-[A-Za-z0-9_]+/.exec(hash)?.[0];
/** The app a frame shows: its launchpad intent, else its address without query and hash (an app run on its own). */
export function appAt(url: string): string {
  const i = url.indexOf("#");
  return appIn(i < 0 ? "" : url.slice(i)) ?? (i < 0 ? url : url.slice(0, i)).replace(/\?.*$/, "");
}

/** Actions that type, tick or only look: they do not move the session to another object or draft. */
const STAYS = new Set(["set", "fill", "check", "combo", "scroll", "focus", "f4"]);

/** What SAP GUI's grid action means on a Fiori table: a row selected, or a row pressed (opened). */
export function fioriGridOp(action: Action): "select" | "press" | undefined {
  if (action.do !== "grid" || typeof action.row !== "number") return undefined;
  const how = String(action.how ?? "select").toLowerCase();
  if (how === "select") return "select";
  if (how === "double" || how === "dblclick" || how === "open" || how === "press" || how === "click") return "press";
  return undefined;
}

const normText = (t: string) => t.replace(/\s+/g, " ").trim();

/**
 * Which entry of a dropdown list `wanted` names, by the entries' texts: the
 * index of the one entry, else the texts of the entries it could mean (none:
 * no entry matches). Tried in turn, and the first rule that finds entries
 * decides: the whole text; the whole text in any case; whole words of the
 * text ("10" is "10 Plant Ten", not "100"); a part of the text. Past the
 * first rule only one entry may match, so "10" never picks "100" by chance.
 */
export function pickEntry(texts: string[], wanted: string): number | string[] {
  const all = texts.map(normText);
  const w = normText(wanted);
  if (!w) return [];
  const lw = w.toLowerCase();
  const word = new RegExp(`(^|\\s)${lw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\s|$)`);
  const rules: ((t: string) => boolean)[] = [(t) => t === w, (t) => t.toLowerCase() === lw, (t) => word.test(t.toLowerCase()), (t) => t.toLowerCase().includes(lw)];
  for (const [n, rule] of rules.entries()) {
    const hits = all.flatMap((t, i) => (t && rule(t) ? [i] : []));
    // Entries of the very same text cannot be told apart by any text: the first is taken.
    if (hits.length === 1 || (n === 0 && hits.length > 1)) return hits[0] as number;
    if (hits.length > 1) return hits.map((i) => all[i] as string);
  }
  return [];
}

/**
 * The answer to Back (or the launchpad's back or home button) on an app with unsaved input: nothing was left, and the
 * user decides. `dialogs`: the launchpad's question, which came and was answered Cancel.
 */
export function leaveText(what: string, dialogs: string[] = []): string {
  const asked = dialogs.length
    ? `the launchpad asked ${dialogs.map((d) => `"${d.slice(0, 160)}"`).join(", ")}; the server answered Cancel, so the app stays as it was and nothing was lost`
    : "the launchpad says the app holds unsaved input, and leaving it would ask whether to lose it";
  return `${what} was not done: ${asked}. Whether that input is kept or lost is the user's decision: work on in the app, or ask the user to save or discard the input, then go back.`;
}

/** The longest wait an action's own "timeout" asks for. */
const MAX_WAIT_MS = 600_000;

export interface FioriOptions {
  /** Use RecordReplay.waitForUI5 to know when the page is idle (default), or only UI5's busy state. */
  recordReplay: boolean;
  idleTimeoutMs: number;
  /** Say what UI5's autowaiter waited on when a wait was long (SAP_TIMINGS=on): in the timing line, not the answer. */
  diagnose?: boolean;
}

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

/** Said when the server's own window was restored but the action is not tried again (or failed again). */
export const RESTORED_LOOK = "The browser window was minimised; it is shown again now, but the action did not go through. Look at the screen (sap_look), then act again.";

/** A click did not go through in the server's own window, which was minimised and is restored now: the act tries once more. */
export class WindowRestored extends Error {
  constructor() {
    super("The browser window was minimised; it is restored now.");
  }
}

export class FioriDriver implements Driver {
  info: SessionInfo;
  private page: Page;
  private recordReplay: boolean;
  /** waitForUI5 ran out while the page showed no busy sign, this many times in a row. */
  private rrMisses = 0;
  /** When the last idle wait ended. */
  private idleAt = 0;
  /** The last act went to a Web GUI frame and sent SAP nothing (`stayedInPage`). */
  private inPage = false;
  /** Where the time went (SAP-6): `timing`. */
  private phases = new Phases();
  /** The last plain look of each kind (compact or full), while the page has not changed since. */
  private seen = new Map<string, Seen>();
  /**
   * The rows of the last plain compact look, by their ids in it: what the agent holds of the page's tables. The next
   * compact look keeps those its table still draws on screen, out of the viewport too (page/look.ts Ui5LookOptions.held).
   */
  private heldRows: string[] = [];
  /**
   * The address when the action running began, and whether it went to a Web GUI or Web Dynpro frame: either way
   * another app's frame may still come after UI5 is idle, and the wait after it stays the fixed one (settle).
   */
  private actAt: string | undefined;
  private actInFrame = false;
  /** The last settle left the fixed SETTLE_FIXED_MS out (the autowaiter said idle and nothing moved). */
  private settledFast = false;
  /**
   * For how long the page's hold after an action alone kept the last wait going (ui5Idle's sayHeld): UI5 had nothing
   * to wait for in that time. Of several UI5 frames, the shortest; 0 after a wait that work ended.
   */
  private heldMs = 0;
  /**
   * Drafts the session may change with writes off (draftKey, SAP-164): those the user opened at its hand-over. A draft
   * the session finds otherwise (on screen when it came, or reached from a list) is the user's, or another's.
   */
  private ownDrafts = new Set<string>();
  /**
   * The apps (appAt, one per UI5 frame) whose Edit or Create was handed over to the user (refused with writes off) on
   * a page that was no draft: the next draft of that app the session finds is the one the user opened for it. Ended
   * by the next step of the session's own that may move it, after the draft it finds on screen then is claimed.
   */
  private handedOver: Set<string> | undefined;
  /**
   * A smart link judged for a press with writes off (SAP-203): its navigation straight to its one app is held as it is
   * pressed (page/draft.ts ui5HoldDirect), so that its popover opens instead and the app is judged as its link's. `required`:
   * judged by SMART_LINK_RULE, which counts on the hold, so the press does not run without it. By the control's
   * whole id, which act is given (core/guard.ts asJudged); kept until that press, whatever else is judged before it.
   */
  private holdDirect = new Map<string, boolean>();
  /**
   * Where each table kept its settings when a select of its columns was judged (assessHere), by the table's whole id:
   * the act presses the OK of a table that saves its settings at once only when the guard was told so (showColumns).
   */
  private columnsJudged = new Map<string, ColumnSettings["keeps"]>();
  /** The risk each open was judged at (assessNow), by its app as written and as judged; read once by its act (openMayWrite). */
  private openJudged = new Map<string, Risk>();
  /** The session put input in a Web Dynpro app of the tab (a set, check, combo or select) since the last open. */
  private wdaInput = false;
  /** While a person recording watches the tab: runs an action of the server's, the page told it is the server's (person.ts). */
  private personAround: (<T>(run: () => Promise<T>) => Promise<T>) | undefined;
  /**
   * The launchpad's dirty flag was clear when the session first put input in the Web Dynpro app (wdaInput): a flag on
   * since then is the session's input alone, which leaving may discard.
   */
  private wdaOwnOnly = false;

  /** The least time a read of the page or an input to it is given before the tab counts as not answering (answerMs): tests shorten it. */
  minAnswerMs = MIN_ANSWER_MS;
  /** The wait of the action running: its "timeout" when it gives one, else the idle wait. */
  private waitMs: number;
  /**
   * The action running, for its answer when the tab stops answering (SAP-235): its label, whether the page was given
   * anything (an input, or a page function that acts), the requests to SAP counted when it was (sapRequests), and
   * whether an input that ran out of its own time had reached the page (inputReached).
   */
  private acting: { label: string; given: boolean; sent: number; reached?: boolean; frame?: Frame } | undefined;

  constructor(
    private tab: ChromeTab,
    info: SessionInfo,
    private n: number,
    private options: FioriOptions,
  ) {
    this.info = info;
    this.page = tab.page;
    this.recordReplay = options.recordReplay;
    this.waitMs = options.idleTimeoutMs;
  }

  // ---- a tab that does not answer (SAP-235)

  /** How long a read of the page or an input to it may take before the tab counts as not answering: the action's wait, minAnswerMs at least. */
  private answerMs(): number {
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
  private requested(): boolean {
    return !!this.acting?.given && sapRequests(this.page) > this.acting.sent;
  }

  /**
   * `f.evaluate`, within answerMs: TabFrozen when the page does not answer in that time. Never sent to a tab known not
   * to answer: it would run when the tab answers again, and a page function may act in the page.
   */
  private ev(f: Frame): Frame["evaluate"] {
    return ((fn: never, arg?: never) => {
      const since = frozenAt(this.page);
      if (since !== undefined) return Promise.reject(new TabFrozen(since));
      return answerWithin(this.page, f.evaluate(fn, arg), f, this.answerMs());
    }) as Frame["evaluate"];
  }

  /** A read of frame `f` through Playwright (a locator's count or texts), within answerMs; never on a tab known not to answer. */
  private read<T>(f: Frame, run: () => Promise<T>): Promise<T> {
    const since = frozenAt(this.page);
    if (since !== undefined) return Promise.reject(new TabFrozen(since));
    return answerWithin(this.page, Promise.resolve().then(run), f, this.answerMs());
  }

  /**
   * An input to frame `f` (a click, keys, text, or a page function that acts), within answerMs. Never to a tab known not
   * to answer: the browser would hold it and give it to the page when it answers again, a second Save.
   */
  private give<T>(f: Frame, run: () => Promise<T>, kind?: "click" | "fill"): Promise<T> {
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
  private quick<T>(read: () => Promise<T>, ms: number, otherwise: T): Promise<T> {
    const since = frozenAt(this.page);
    if (since !== undefined) return Promise.reject(new TabFrozen(since));
    return within(Promise.resolve().then(read), ms, otherwise);
  }

  /**
   * An action's failure as it is; on a tab that stopped answering, what was sent and what to do instead (SAP-235). An
   * answer of a frame's own surface that says so already (SentAnswer) is passed on.
   */
  private sentOrNot(e: unknown): unknown {
    if (e instanceof SentAnswer || !this.acting) return e;
    const since = e instanceof TabFrozen ? e.since : frozenAt(this.page);
    if (since === undefined) return e;
    return new SentAnswer(frozenText(this.acting.label, since, this.acting.given, this.requested(), false));
  }

  /** An answer about a step a Web GUI or Web Dynpro frame took, after which the tab stopped answering: both said. */
  private thenFrozen(note: string, since: number): SentAnswer {
    return new SentAnswer(`${note.split("\n")[0]}; then the tab stopped answering (no answer for ${frozenFor(since)} s). If it saves, posts or changes a draft, it may have saved: do not send it again. ${FROZEN_NEXT}`);
  }

  /** The idle wait after a frame's own step: when the tab stopped answering, when it did; else undefined. */
  private idleAfterFrame(): Promise<number | undefined> {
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
   * while a list is set (core/registry.ts); undefined otherwise.
   */
  systemCheck: ((info: SessionInfo) => string | undefined) | undefined = undefined;

  /**
   * SAP_WRITE_SYSTEMS is set: the session's facts name the systems of the apps in the launchpad's frames (`inner`) also
   * when the launchpad names its own, so the write list judges the system a write in a frame goes to (a hub launchpad
   * runs its Web GUI apps on a back end). Set by the registry (core/registry.ts).
   */
  readsInner = false;

  private async checkedFrame(): Promise<void> {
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
  private async refuseUnsureStart(a: Assessment): Promise<Assessment> {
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
  private readonly apart = new WeakSet<Frame>();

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
  private quickOf<T>(f: Frame, read: () => Promise<T>, ms: number, otherwise: T): Promise<T> {
    const since = frozenAt(this.page);
    if (since !== undefined) return Promise.reject(new TabFrozen(since));
    return this.fromFrame(f, Promise.resolve().then(read), ms, otherwise);
  }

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

  /**
   * Does this page draw a frame Playwright does not list? One whose shared address sent the browser on to a site that is
   * not shared (a single sign-on): the extension let go of it before it had a page, and nothing else tells of it.
   */
  private async unlisted(parent: Frame): Promise<boolean> {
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

  private frames(): Promise<{ ui5: Frame[]; webgui: Frame[]; webdynpro: Frame[]; unread: Frame[]; silent: number }> {
    return this.phases.time("frames", () => this.framesNow());
  }

  private async framesNow(): Promise<{ ui5: Frame[]; webgui: Frame[]; webdynpro: Frame[]; unread: Frame[]; silent: number }> {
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
  private async idle(timeoutMs = this.options.idleTimeoutMs, atOnce = false): Promise<string> {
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

  /** The frames of the tab now, in order. */
  private liveFrames(): Frame[] {
    return this.page.frames().filter((f) => !f.isDetached());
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
    const text = await this.phases.time("read", () => this.quickOf(f, () => f.evaluate(plainText, PLAIN_MAX).catch(() => undefined), 3000, undefined));
    if (!text || text.w < FRAME_MIN.w || text.h < FRAME_MIN.h) return part;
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
   * With writes off, an action that changes a draft (risk.ts draftChange) on a page that is a draft this session did
   * not open: a write, handed over to the user (SAP-164). A draft of the app whose Edit or Create was handed over is
   * the user's answer to it, and the session's from then on. A frame that does not say whether its page is a draft is
   * not known to hold none: the step is not run, and the agent looks and sends it again.
   * A change the guard runs on a draft (the session's own, or any with writes on) still changes what the server holds:
   * `changesDraft`, for the ledger (SAP-199) and the runner. With writes on, a page that does not say is counted as a
   * draft. So is a page that shows no draft but holds a document open for change (ui5Editing), where the server may
   * keep the change too: a Fiori elements app that names an object by its number showed no sign of its draft (live
   * 2026-12-22, Manage Sales Orders V2: SalesOrderManage(''), Cancel, no IsActiveEntity). A mark only: the guard runs
   * the action as before.
   */
  private async foreignDraft(a: Assessment, action: Action, facts: ControlFacts | undefined, ctx: KeyContext, ui5: Frame[], options: AssessOptions): Promise<Assessment> {
    if (a.risk === "commit") return a;
    const change = draftChange(action, facts, ctx);
    if (!change) return a;
    const draft = await this.draftOn(ui5);
    const marked = async (): Promise<Assessment> => ((await this.editing(ui5)) === true ? { ...a, changesDraft: true } : a);
    if (options.writes === "on") return draft === null ? marked() : { ...a, changesDraft: true };
    if (draft === undefined) throw new ActionError(`"${action.do}" was not run: a frame of the page did not say whether the page is a draft (it may be busy). Look, then send the step again.`);
    if (!draft) return marked();
    if (await this.claim(draft)) return { ...a, changesDraft: true };
    return { ...a, risk: "commit", reason: change, editing: true };
  }

  /** The draft on screen, with the app of its frame: null when no frame shows one, undefined when a frame did not say. */
  private async draftOn(ui5: Frame[]): Promise<OnScreenDraft | null | undefined> {
    let found: OnScreenDraft | null = null;
    for (const f of ui5) {
      const r = await this.quick(() => f.evaluate(ui5Draft, [] as string[]).catch(() => undefined), 3000, undefined);
      if (r === undefined) return undefined;
      if (found || !r) continue;
      const app = appAt(f.url());
      found = { app, frame: f, parts: draftParts(app, r) };
    }
    return found;
  }

  /**
   * Is this draft the session's? Each of its parts (a draft known by its fields' binding may show several) is one it
   * claimed, by any of its keys or the page's mark; else it is the first draft of the app whose Edit or Create it handed
   * over (claimed now). A draft that is the session's adds the keys it shows now (an item's, a new draft's saved path),
   * and its contexts are marked in the page.
   */
  private async claim(draft: OnScreenDraft): Promise<boolean> {
    const mine = draft.parts.every((p) => p.own || p.keys.some((k) => this.ownDrafts.has(k)));
    if (!mine) {
      if (!this.handedOver?.has(draft.app)) return false;
      this.handedOver = undefined;
    }
    for (const p of draft.parts) for (const k of p.keys) this.ownDrafts.add(k);
    const paths = draft.parts.flatMap((p) => (p.path ? [p.path] : []));
    if (paths.length) await this.quick(() => draft.frame.evaluate(ui5Draft, paths).catch(() => undefined), 3000, undefined);
    return true;
  }

  /** The draft the page on screen is, if it is one (see ui5Draft); null when it is not or the page does not say. */
  private async draft(): Promise<{ title: string; hash: string; bound?: BoundDraft[] } | null> {
    return this.quick(() => this.page.mainFrame().evaluate(ui5Draft, [] as string[]), 3000, null);
  }

  // ---- routing

  /**
   * Runs the in-page control function in each UI5 frame until one knows the id. A handle is a tail unique in its own
   * frame: when it is no whole id there and another frame (the launchpad around an app's iframe) names a control by it
   * too, it names several, and the action is refused with each of them.
   */
  private async control(req: ControlRequest, ui5: Frame[]): Promise<{ frame: Frame; result: ControlResult } | undefined> {
    if (req.handle && ui5.length > 1) {
      const facts = { handle: req.handle, op: "facts" } as ControlRequest;
      const hits: { frame: Frame; result: ControlResult }[] = [];
      for (const f of ui5) {
        const result = await this.ev(f)(ui5Control, facts).catch(unlessFrozen(null));
        if (result && (result.status === "SEVERAL" || (result.status === "FACTS" && result.facts))) hits.push({ frame: f, result });
      }
      const handle = String(req.handle).trim().replace(/^#/, "").replace(/^id=/, "");
      const exact = hits.filter((x) => x.result.id === handle);
      if (hits.length > 1 && exact.length !== 1) {
        const several = hits.flatMap((x) => x.result.several ?? (x.result.facts ? [`${x.result.facts.type.replace(/^sap\.(m|f|ui\.core|uxap|ui\.comp|ui\.mdc|ui\.table)\./, "")} #${x.result.id ?? x.result.facts.id}${x.result.facts.text ? ` "${x.result.facts.text}"` : ""}`] : []));
        return { frame: hits[0]!.frame, result: { status: "SEVERAL", note: handle, several: several.slice(0, 6) } };
      }
      const only = exact[0] ?? hits[0];
      if (only) return req.op === "facts" ? only : this.control(req, [only.frame]);
    }
    let miss: { frame: Frame; result: ControlResult } | undefined;
    for (const f of ui5) {
      // A request that acts (not a read of the control's facts) may change the page, a choice made through the
      // control's API: from here SAP may have the step.
      const before = this.acting?.given;
      const ask = req.op === "facts" || req.op === "columns" ? this.ev(f)(ui5Control, req) : this.give(f, () => f.evaluate(ui5Control, req));
      const result = await ask.catch((e: Error): ControlResult => {
        if (e instanceof TabFrozen) throw e;
        return { status: "NOUI5", note: e.message.split("\n")[0] ?? "" };
      });
      // Only a request that acted through the control's API (DONE) or drew a filter (SHOWN) gave the page anything; a
      // mark of the element to act on (TARGET and the like), or no control, gave it nothing.
      if (this.acting && !before && result.status !== "DONE" && result.status !== "SHOWN") this.acting.given = false;
      if (result.status === "NOUI5" || result.status === "NOTFOUND") continue;
      // A request without an id (the focused control, the page's scroll area) is answered by every frame: take the first that did something.
      if (!req.handle && result.status === "FACTS" && !result.facts && !result.dialogDefault) {
        miss ??= { frame: f, result };
        continue;
      }
      return { frame: f, result };
    }
    return miss;
  }

  /**
   * Does this action belong to a Web Dynpro frame? An action on a control does when the frame's view has its id; a
   * key but Back, when the focus is in the frame (a frame that cannot say counts as focused). The same answer for the judge
   * and the act: both ask here first.
   */
  private async toWebdynpro(action: Action, wd: Frame[]): Promise<Frame | undefined> {
    if (action.do === "open") return undefined;
    if (action.id) {
      for (const f of wd) if (await webdynproHas(f, action.id)) return f;
      return undefined;
    }
    // Back is no key into the frame: it is the launchpad's back button, as with the focus in a frame not read.
    if (action.do === "key" && keyOf(action)?.name !== "back") for (const f of wd) if (await focusIn([f])) return f;
    return undefined;
  }

  /**
   * Does this action belong to the Web GUI frame? Keys and id-less actions do when it is the app on screen and no UI5 popup
   * covers it. A key goes to the first Web GUI frame wherever the focus is: Web GUI focuses its frame before it presses
   * (WebGuiSession.pressKey), so the frame judged is the frame acted on, never one chosen by where the focus happens to be.
   */
  private async toWebgui(action: Action, ui5: Frame[], wf: Frame[]): Promise<Frame | undefined> {
    const frame = wf[0];
    if (!frame) return undefined;
    if (WEBGUI_ONLY.has(action.do)) return frame;
    if (action.id) return (await this.control({ handle: action.id, op: "facts" }, ui5)) ? undefined : frame;
    if (action.do === "scroll") return undefined;
    const popup = await this.quick(
      () => this.page.mainFrame().evaluate(() => Array.from(document.querySelectorAll(".sapMDialog, .sapMPopover")).some((e) => (e as HTMLElement).offsetWidth > 0)),
      3000,
      false,
    );
    return popup ? undefined : frame;
  }

  /** Is the tab on a logon page? Every frame is asked: a launchpad can show the logon of another system in a frame. A frame that does not answer in time is not one. */
  private async onLogon(): Promise<boolean> {
    for (const f of this.page.frames()) {
      if (f.isDetached()) continue;
      if (await this.quickOf(f, () => f.evaluate(ui5Logon), 3000, false)) return true;
    }
    return false;
  }

  /** This server never acts on a logon page: not a key, not a click. */
  private async refuseLogon(): Promise<void> {
    if (await this.onLogon()) throw new ActionError(LOGON_REFUSAL);
  }

  assess(action: Action, options: AssessOptions = {}): Promise<Assessment> {
    return this.phases.time("assess", () => this.assessNow(action, options));
  }

  private async assessNow(action: Action, options: AssessOptions): Promise<Assessment> {
    await tabAnswers(this.page);
    await this.refuseLogon();
    const a = await this.assessHere(action, options);
    const judged = action.do === "open" ? a : await this.refuseUnsureStart(a);
    if (action.do === "open") {
      // A batch judges its later steps too before it acts: a few are kept, the oldest dropped.
      for (const app of [action.app, judged.app]) if (typeof app === "string") this.openJudged.set(app, judged.risk);
      for (const old of [...this.openJudged.keys()].slice(0, Math.max(0, this.openJudged.size - 16))) this.openJudged.delete(old);
    }
    // A tab that stopped answering while it was read: nothing is judged on what could not be read there (SAP-235).
    notFrozen(this.page);
    return judged;
  }

  /**
   * A link of a quick view runs as its press navigates: to the address the launchpad resolves its intent to. Judged
   * as open judges that intent: a target mapping that starts the app with a function code or in edit mode, or a
   * launchpad that does not say, is a commit (risk.ts targetWrites).
   */
  private async quickViewTarget(a: Assessment, facts: ControlFacts | undefined): Promise<Assessment> {
    const app = (a as { rule?: string }).rule === QUICK_VIEW_RULE ? appOf(facts?.href) : undefined;
    if (!app) return a;
    const found: { ok?: boolean; resolved?: string | null } = await this.quick(() => this.page.mainFrame().evaluate(ui5Apps, { hash: app }), 8000, { apps: [] as LaunchpadApp[], resolved: null });
    const why =
      typeof found.resolved === "string"
        ? targetWrites(found.resolved)
        : found.ok === false || !("resolved" in found)
          ? "the launchpad cannot open this link, so where it goes is not known"
          : "the launchpad did not say how it starts the app, so it may start in edit mode";
    // SAP_WRITE_SYSTEMS: where the link goes, when not the launchpad's system.
    const to = this.readsInner ? (found.resolved === undefined ? {} : targetApp(found.resolved, this.page.url())) : undefined;
    if (!why) return a;
    const shown = app.replace(/\?.*$/, "");
    return { ...a, risk: "commit", reason: `${a.reason}, to ${shown}: ${why}`, refusal: `The link to ${shown} was not pressed: ${why}. Ask the user to press it, or read the object in a display app ({"do":"open","app":"<words>"} names the launchpad's apps).`, ...(to ? { writesTo: to } : {}) };
  }

  private async assessHere(action: Action, options: AssessOptions): Promise<Assessment> {
    // Opening an app is the launchpad's, whatever app is on screen.
    if (action.do === "open") {
      // A Web Dynpro app's address (field test 2026-12-12, F15: refused as a URL, so no WDA task could start): the
      // launchpad's own start of it, Shell-startWDA, judged and opened as that intent.
      const address = typeof action.app === "string" ? wdaOfAddress(action.app) : undefined;
      if (address) return this.assessWda(action, address, options);
      const app = intentOf(action.app);
      // An app's title, or an intent the launchpad cannot open (bench 2026-12-07, O2C-08: guessed intents answered
      // with an error dialog, 17-33 turns): nothing is opened; the apps of that title or those words are named.
      // A transaction code ("MMBE", field test 2026-12-13): the tile that starts it, else Shell-startGUI with it.
      const tcode = typeof action.app === "string" ? writtenTransactionOf(action.app) : undefined;
      // A Web Dynpro application's name ("/SCMTMS/FRE_ORDER", field test 2026-12-15, SAP-139: tried as a transaction
      // alone, in 4 of 4 runs): with its configuration it is no transaction; else the tile that starts it, below.
      const wdaName = !app && typeof action.app === "string" ? writtenWdaNameOf(action.app) : undefined;
      if (wdaName && action.config !== undefined) return this.assessWda(action, { app: wdaName }, options);
      // A name SAP already said is no transaction, here: its application, never Shell-startGUI again (NO_TCODE).
      if (wdaName && this.noTcode().has(wdaName.toUpperCase())) return this.assessWda(withoutKey(action), { app: wdaName }, options);
      if (action.config !== undefined) throw new ActionError(CONFIG_HELP);
      const code = tcode ? { tcode } : wdaName ? { tcode: wdaName, wdaOnly: true } : {};
      const ask = app ? (/^#?Shell-/i.test(app) ? undefined : { hash: app.startsWith("#") ? app : `#${app}` }) : typeof action.app === "string" && action.app.trim() ? { title: action.app.trim(), ...code } : undefined;
      // A launchpad that does not answer in time is not known to start the app in display mode (`resolved` null).
      const found: Awaited<ReturnType<typeof ui5Apps>> | undefined = ask ? await this.quick(() => this.page.mainFrame().evaluate(ui5Apps, ask), 8000, { apps: [] as LaunchpadApp[], resolved: null }) : undefined;
      // The address written is judged, and the one the launchpad resolves it to: a target mapping's default parameters
      // can start it in create or edit mode (a draft) that the intent does not show.
      // SAP_WRITE_SYSTEMS: where the app opens, when not the launchpad's system (a system alias, another origin, not
      // known): an open that writes is judged there (guard.ts decide).
      const to = this.readsInner ? (typeof action.app === "string" ? targetApp(action.app, this.page.url()) : undefined) ?? (found && found.resolved !== undefined ? targetApp(found.resolved, this.page.url()) : undefined) : undefined;
      const judged = (base: Assessment, shown: string): Assessment => {
        const out = judgedRisk(base, shown);
        return to ? { ...out, writesTo: to } : out;
      };
      const judgedRisk = (base: Assessment, shown: string): Assessment => {
        if (base.risk === "commit" || !found || found.resolved === undefined) return base;
        const why = found.resolved === null ? "the launchpad did not say how it starts the app, so it may start in edit mode" : targetWrites(found.resolved);
        if (!why) return base;
        return { ...base, risk: "commit", reason: `open ${shown.slice(0, 80)}: ${why}`, refusal: `open ${shown.slice(0, 80)} was not run: ${why}. Open a display app of that object instead (the launchpad's apps of its name), or ask the user to open it.` };
      };
      // A title or a business object the user's launchpad names one app for: judged and opened as that intent.
      const picked = !app && found?.pick ? intentOf(found.pick) : undefined;
      if (picked) {
        const base: Assessment = { ...judged(assessAction({ ...action, app: picked }, undefined), picked), app: picked };
        // No tile starts the name, and it may be a transaction or a Web Dynpro application: Shell-startGUI first, and
        // when SAP answers that it is no transaction, the application of that name (open), judged here with it.
        // A key goes with neither: a transaction in a frame takes none (openObject), and a Web Dynpro app opens at its
        // first screen; the answer says it was not used (0.8.2 round 2: with a key, no fallback cost a call).
        if (!wdaName || !/^#Shell-startGUI\?/i.test(picked) || base.risk === "commit") return base;
        const alt = await this.assessWda(withoutKey(action), { app: wdaName }, options).catch(() => undefined);
        return alt?.app && alt.risk !== "commit" ? { ...base, risk: alt.risk === "navigate" ? "navigate" : base.risk, orApp: alt.app } : base;
      }
      // A Web Dynpro application's name no transaction can have, and no tile starts: opened as that application.
      if (wdaName && !tcode) return this.assessWda(withoutKey(action), { app: wdaName }, options);
      if (!app && tcode && found?.gui === false && !found.apps.length)
        throw new ActionError(`${tcode} is a transaction code: this launchpad has no app that starts it (no tile of the user's catalogs, and it cannot start it with #Shell-startGUI); nothing was opened. Search the launchpad for the task's words ({"do":"open","app":"<words>"} names its apps), or open ${tcode} in a Web GUI or SAP GUI session.`);
      // Words of a title several apps have: the apps, as the answer (not a failure: M5 field test, 3 deliberate searches
      // answered as errors), and nothing opened.
      if (!app && found?.apps.length) {
        const words = String(action.app).trim();
        const titled = found.apps.some((x) => x.title.toLowerCase() === words.toLowerCase());
        throw new AppsListed(`Apps ${titled ? "titled" : "with the words"} ${JSON.stringify(words.slice(0, 80))}${closest(found, "; more words narrow it")}; nothing was opened: ${appsText(found.apps)}.`);
      }
      if (!app)
        throw new ActionError(
          // Words no app of the catalogs has (SAP-174): said so, not taken for a malformed address.
          found?.searched && ask && "title" in ask && found.unstartable?.length
            ? `No app the launchpad can open has most of the words "${ask.title.slice(0, 80)}"; nothing was opened. The catalogs' apps with those words cannot be started from an address: ${found.unstartable.map((x) => `"${x.title}"`).join(", ")}. Ask the user to press their tile, or try other words of the app's title.`
            : found?.searched && ask && "title" in ask
              ? `No app of the user's launchpad has most of the words "${ask.title.slice(0, 80)}"; nothing was opened. Try other words of the app's title (a word such as "incomplete" or "overdue" finds more than "display" or "manage"), or ${OPEN_HELP.charAt(0).toLowerCase()}${OPEN_HELP.slice(1)}`
              : OPEN_HELP,
        );
      if (found?.ok === false) {
        // The address alone is not an app, but its tile with the parameters it passes is: opened as the tile opens it.
        if (found.pick) return { ...judged(assessAction({ ...action, app: found.pick }, undefined), found.pick), app: found.pick };
        const listed = found.unstartable?.find((x) => x.intent.replace(/[?&].*$/, "").toLowerCase() === app.replace(/[?&].*$/, "").toLowerCase());
        if (listed) throw new ActionError(`The user's catalogs have ${app} ("${listed.title}"), but the launchpad cannot start it from an address; nothing was opened. Press its tile: search the launchpad for "${listed.title}".`);
        // An intent with parameters of its own ("#PurchaseOrder-display?PurchaseOrder=4500000002", field test 2026-12-15):
        // the app is named without them, and the object's key goes in "key".
        const params = /\?(.+)$/.exec(app)?.[1];
        const named = params ? `${app.slice(0, app.indexOf("?"))} that takes ${params}` : app;
        const key = params ? ` An object's key goes in "key", not in the address: {"do":"open","app":"<intent>","key":${JSON.stringify(params)}}.` : "";
        // With a list, what to do when none of it is the app (0.9.0 open-ended set: after 2 of 13 such lists, and 5 of 16
        // on M5, the next call guessed another intent; the 4 answers that named the search by words were all followed).
        throw new ActionError(`This launchpad has no app ${named} (not in the user's catalogs); nothing was opened.${found.apps.length ? ` Apps with those words${closest(found)}: ${appsText(found.apps)}. ${NOT_LISTED}` : ' No app has most of its words: search by the words of the app\'s title ({"do":"open","app":"<words>"} names the apps that have them), or take the intent from a tile or a link.'}${key}`);
      }
      return judged(assessAction(action, undefined), app);
    }
    // `silent`: the frames that did not answer this read, as it counted them; another read meanwhile (a person
    // recording's watch, SAP-234) does not change it.
    const { ui5, webgui: wf, webdynpro: wd, unread, silent } = await this.frames();
    // An id of a Web Dynpro app's view, or a key with the focus in its frame: judged by the Web Dynpro rules. A key its
    // reader does not place on a control it read is judged as in a frame this server does not read (`unreadFloor`).
    const wdf = await this.toWebdynpro(action, wd);
    if (wdf) return webdynproAssessInFrame(wdf, action, { unreadFloor: true });
    const frame = await this.toWebgui(action, ui5, wf);
    if (frame) return webguiAssessInFrame(frame, action);
    // A key the surface does not have fails here, before the guard judges it.
    if (action.do === "key" && ui5.length && !keyOf(action)) throw unknownKey(action);
    // A table's id with "col" and no "row": its columns shown through its own settings (showColumns), judged by where
    // the table keeps its settings and by its Settings button as a press of it is judged. Acted on by the whole id.
    const cols = columnsAsked(action);
    const table = cols ? await this.columnSettings(String(action.id), ui5) : undefined;
    if (cols && table) {
      const why = columnsRefusal(action, table.s);
      if (why) throw new ActionError(why);
      const press: Assessment = table.s.dialog || !table.s.button ? { risk: "read", reason: "" } : await this.assessHere({ do: "press", id: table.s.button }, options);
      const judged = assessColumns(press, table.s, cols);
      this.columnsJudged.set(table.id, table.s.keeps);
      return table.id !== action.id ? { ...judged, resolved: table.id, named: true } : judged;
    }
    // A table's id with "row": judged as the action on that row, as act runs it; acted on by the table's whole id.
    const onRow = await this.onRow(action, ui5);
    if (onRow) {
      const { resolved: _r, named: _n, ...judged } = await this.assessHere(onRow.action, options);
      return onRow.table && onRow.table !== action.id ? { ...judged, resolved: onRow.table, named: true } : judged;
    }
    if (WEBGUI_ONLY.has(action.do) && !fioriTreeHow(action)) {
      // An okcode that names an app, a grid row: judged as the Fiori action it becomes.
      const as = await this.inFiori(action, ui5).catch(() => undefined);
      if (as) return this.assessHere(as.action, options);
      return { risk: "read", reason: `"${action.do}" needs a Web GUI screen, and none is open in this tab` };
    }
    // The focused control and the open dialog's default button (Enter and Space press them), and the page's language,
    // from every frame: the launchpad and the app in its iframe each have their own.
    const { answers: here, unanswered, foreignFocus } = await this.focusFacts(ui5);
    const [focused, ...alsoFocused] = here.flatMap((r) => (r.facts ? [r.facts] : []));
    const [dialogDefault, ...alsoDefaults] = here.flatMap((r) => (r.dialogDefault ? [r.dialogDefault] : []));
    const unreadFocus = action.do === "key" && (await focusIn(unread));
    const ctx = { focused, alsoFocused, dialogDefault, alsoDefaults, unanswered: unanswered + silent, unreadFocus, foreignFocus, language: here.find((r) => r.language)?.language };
    // A page of UI5 alone, with no Web GUI, Web Dynpro or unread frame: whether a draft is open decides what a refusal
    // says. Not read where no refusal can follow (writes on), nor where a frame missed focusFacts: it would not answer.
    const editing = async (a: Assessment): Promise<Assessment> =>
      a.risk !== "commit" || options.writes === "on" || ctx.unanswered > 0 || wf.length || wd.length || unread.length ? a : withEditing(a, await this.editing(ui5));
    if (action.do === "key" || !action.id) return editing(await this.foreignDraft(assessAction(action, undefined, ctx), action, undefined, ctx, ui5, options));
    // An action on a control: Enter after set lands in the control's frame, on that frame's dialog (the others' too, as
    // which frame has the focus then is not certain).
    const hit = await this.control({ handle: action.id, op: "facts" }, ui5);
    const mine = hit?.result.dialogDefault;
    const others = here.flatMap((r) => (r.dialogDefault && r.dialogDefault.id !== mine?.id ? [r.dialogDefault] : []));
    if (hit?.result.status === "SEVERAL") throw severalControls(String(action.id), hit.result.several ?? [], hit.result.kept);
    if (!hit?.result.facts && typeof action.id === "string" && action.id.trim() && action.do !== "scroll" && action.do !== "f4") throw await this.noControl(action.id, ui5);
    const judged = await this.foreignDraft(
      await this.quickViewTarget(assessAction(action, hit?.result.facts, { ...ctx, dialogDefault: mine, alsoDefaults: others, language: hit?.result.language ?? ctx.language }), hit?.result.facts),
      action,
      hit?.result.facts,
      ctx,
      ui5,
      options,
    );
    // A handle (a tail of the id) is acted on by the whole id of the control judged (core/guard.ts asJudged), a
    // table's with its row and column too: the handle is resolved once, here.
    const whole = hit?.result.facts ? hit.result.id : undefined;
    const told = await editing(judged);
    // A press of a smart link that runs with writes off: its navigation straight to its one app is held (act1). A double
    // click on it is its press, once (SAP-219).
    const facts = hit?.result.facts;
    if (options.writes !== "on" && told.risk !== "commit" && (action.do === "press" || action.do === "click" || action.do === "dblclick") && facts?.type === "sap.ui.comp.navpopover.SmartLink")
      this.holdDirect.set(whole ?? facts.id, (told as { rule?: string }).rule === SMART_LINK_RULE || this.holdDirect.get(whole ?? facts.id) === true);
    // Edit or Create refused with writes off is the user's to press: the draft they open with it is the session's. Only
    // from a page every frame says is no draft: on a draft (the user's own), the next draft found would be that one.
    if (options.writes !== "on" && told.risk === "commit" && told.editing !== true && makesDraft(action, hit?.result.facts) && (await this.draftOn(ui5)) === null)
      this.handedOver = new Set(ui5.map((f) => appAt(f.url())));
    return whole && whole !== action.id ? { ...told, resolved: whole, named: true } : told;
  }

  /**
   * Why a Web Dynpro app on screen is not started again by an open of its own address; undefined when nothing can be
   * lost: the launchpad's dirty flag is clear, the session put no input in the app since it was opened, and no popup
   * shows. A Web Dynpro app may not tell the launchpad of input in it: the session's own is counted apart.
   */
  private async keepsWda(before: CurrentApp | undefined): Promise<string | undefined> {
    // The launchpad's home page at the app's address (it did not open it): nothing of the app to lose.
    if (before?.home) return undefined;
    // Leaving an app with input the launchpad knows of raises its "unsaved data" question, left for the user: not a
    // way to point to (live S/4 2026-12-19: Back froze the tab on it).
    const input = "it may hold unsaved input, which starting it again would lose. Work on in it, or ask the user to save or discard that input first";
    if (!before || before.dirty) return `${input} (the launchpad says so)`;
    if (this.wdaInput) return `${input} (it was set in it since it was opened)`;
    const { ui5, webdynpro: wd } = await this.frames();
    const popup = "a popup is open in it. Close the popup first, then open the app again";
    if (await this.popupOpen(ui5)) return popup;
    for (const f of wd) if (await webdynproPopupInFrame(f)) return popup;
    return undefined;
  }

  /** Has the launchpad not opened `app` (notOpened)? Asked twice, a second apart: an app may still come. */
  private async notOpenedNow(app: string, before: CurrentApp): Promise<boolean> {
    const now = () => this.quick(() => this.page.mainFrame().evaluate(ui5CurrentApp).catch((): CurrentApp | undefined => undefined), 3000, undefined);
    const first = await now();
    if (!first || !notOpened(app, before, first)) return false;
    await this.page.waitForTimeout(1000);
    const second = await now();
    return !!second && notOpened(app, before, second);
  }

  /**
   * Reloads the tab at the launchpad address `app` (judged), and waits for the app: what the wait says, or undefined
   * when the launchpad has not opened it then either.
   */
  private async reloadAt(app: string): Promise<string | undefined> {
    const hash = app.startsWith("#") ? app : `#${app}`;
    const top = this.page.mainFrame();
    // The address is set without a hashchange (a launchpad that still listens would start the app twice).
    await this.give(top, () => top.evaluate((h) => history.replaceState(history.state, "", h), hash));
    // A reload is no read of the page: it has its own time limit, as long as a launchpad may take to start.
    notFrozen(this.page);
    await this.page.reload({ waitUntil: "domcontentloaded", timeout: 60_000 });
    await this.page.waitForFunction(() => !!(window as unknown as { sap?: { ushell?: { Container?: unknown } } }).sap?.ushell?.Container, undefined, { timeout: 30_000 }).catch(() => {});
    // Held as an action (ui5Idle's ACT_HOLD_MS), as ui5Open holds an open.
    await this.ev(top)(() => {
      ((window as unknown as { __sapMcpInput?: { at: number } }).__sapMcpInput ??= { at: 0 }).at = Date.now();
    }).catch(unlessFrozen(undefined));
    const note = await this.idle();
    return (await this.notOpenedNow(app, { hash: "", home: false, dirty: false })) ? undefined : note;
  }

  /** The names SAP said are no transaction on this tab's launchpad (NO_TCODE), upper case. */
  private noTcode(): Set<string> {
    const key = `${originOf({ url: this.page.url() }) ?? ""}|${this.info.client ?? ""}`;
    let names = NO_TCODE.get(key);
    if (!names) NO_TCODE.set(key, (names = new Set()));
    return names;
  }

  /** An open of a Web Dynpro application (its address, or its name), judged as the Shell-startWDA intent that opens it. */
  private async assessWda(action: Action, named: WdaAddress | { why: string }, options: AssessOptions): Promise<Assessment> {
    const wda = await this.startWda(action, named);
    if (!wda) throw new ActionError(OPEN_HELP);
    const { config: _c, ...plain } = action;
    const { resolved: _r, named: _n, ...judged } = await this.assessHere({ ...plain, app: wda }, options);
    return { ...judged, app: wda };
  }

  /**
   * The Shell-startWDA intent that opens the Web Dynpro app an open's address names ("/sap/bc/webdynpro/sap/x"), or
   * `named`, on this tab's host and client; undefined when "app" is no such address. An address that cannot open here is refused.
   */
  private async startWda(action: Action, named?: WdaAddress | { why: string }): Promise<string | undefined> {
    const w = named ?? (typeof action.app === "string" ? wdaOfAddress(action.app) : undefined);
    if (!w) return undefined;
    const sent = String(action.app).trim().slice(0, 120);
    if ("why" in w) throw new ActionError(`open ${sent}: ${w.why}. Nothing was opened.`);
    const here = originOf({ url: this.page.url() });
    if (w.origin && here && w.origin.toLowerCase() !== here.toLowerCase())
      throw new ActionError(`open ${sent}: that address is on ${w.origin}, and this tab on ${here}; nothing was opened. Open it in a session of that host (sap_sessions lists them).`);
    if (w.client && this.info.client && w.client !== this.info.client) throw new ActionError(`open ${sent}: that address is for client ${w.client}, and this tab is logged on to client ${this.info.client}; nothing was opened.`);
    if (action.key !== undefined) throw new ActionError('open\'s "key" opens an object of a launchpad app; a Web Dynpro app opens at its first screen: open it without "key".');
    // The configuration named as "config", as a Web Dynpro tab takes it; named twice, refused as there.
    const own = typeof action.config === "string" ? action.config.trim().toUpperCase() : undefined;
    if (own && w.config) throw new ActionError(`open ${sent}: the address names configuration ${w.config}, and "config" ${own}; send one of them. Nothing was opened.`);
    const config = own ?? w.config;
    const intent = `#Shell-startWDA?sap-ui2-wd-app-id=${w.app}${config ? `&sap-ui2-wd-conf-id=${config}` : ""}`;
    const can = await this.quick(() => this.page.mainFrame().evaluate(ui5Apps, { hash: intent }), 8000, { apps: [] } as Awaited<ReturnType<typeof ui5Apps>>);
    if (can.ok === false) throw new ActionError(`open ${sent}: this launchpad cannot start Web Dynpro apps (#Shell-startWDA), so nothing was opened. Press a tile that starts the app (search the launchpad for its title).`);
    return intent;
  }

  /**
   * Does the page hold a document open for change (ui5Editing in every UI5 frame)? True when a frame says "open";
   * false when one says "none" and every other frame answers; undefined otherwise: not known, and the refusal keeps the
   * hand-off of a Save (a freestyle or create page may hold the user's input with no draft). Assessment.editing, text only.
   */
  private async editing(ui5: Frame[]): Promise<boolean | undefined> {
    let none = false;
    let unknown = false;
    for (const f of ui5) {
      const r = await this.quick(() => f.evaluate(ui5Editing).catch((): null => null), 3000, null);
      if (r === "open") return true;
      if (r === "none") none = true;
      else unknown ||= r === null;
    }
    return none && !unknown ? false : undefined;
  }

  /**
   * The refusal of an id no frame has, with the ids of the screen closest to it (bench 2026-12-07: "No control" in 23
   * of 90 Fiori runs, mostly a part of a row's id: "__clone19" for ":ColumnListItem-__clone19").
   */
  private async noControl(id: string, ui5: Frame[]): Promise<ActionError> {
    const handles: { id: string; type: string }[] = [];
    for (const f of ui5) handles.push(...viewHandles(await this.quick(() => f.evaluate(ui5Look, { compact: true }).catch(() => ""), 8000, "")));
    return noControl(id, closestFioriIds(handles, id));
  }

  async focused(): Promise<string | undefined> {
    const { answers } = await this.focusFacts((await this.frames()).ui5);
    return answers.find((r) => r.id)?.id;
  }

  /**
   * What each UI5 frame says about its focus and its open dialog (a frame whose focus is in a frame of its own says no
   * control), and how many did not answer: what a key lands on there is not known.
   */
  private async focusFacts(ui5: Frame[]): Promise<{ answers: ControlResult[]; unanswered: number; foreignFocus?: "all" | "press" | undefined }> {
    const answers: ControlResult[] = [];
    let unanswered = 0;
    let foreignFocus: "all" | "press" | undefined;
    for (const f of ui5) {
      const r = await this.quick(() => f.evaluate(ui5Control, { handle: "", op: "facts" } as ControlRequest).catch((): null => null), 5000, null);
      if (!r) unanswered++;
      else if (r.status === "FACTS" && (r.facts || r.dialogDefault || r.language)) answers.push(r);
      // A frame's own focus counts only while the frame has the page's.
      if (r?.foreign && foreignFocus !== "all" && (f === this.page.mainFrame() || (await focusIn([f])))) foreignFocus = r.foreign;
    }
    return { answers, unanswered, foreignFocus };
  }

  /**
   * What an okcode or a grid action means in a tab with no Web GUI screen:
   * "/nPurchaseOrder-manage" opens that app, "/n" the home page; a grid row
   * selected or opened is the row selected or pressed. Undefined when it
   * means nothing here; an ActionError when the row is not there.
   */
  private async inFiori(action: Action, ui5: Frame[]): Promise<{ action: Action; said: string } | undefined> {
    if (action.do === "okcode") {
      const app = fioriIntentOfOkcode(action.value);
      if (!app) return undefined;
      return { action: { do: "open", app }, said: `okcode ${String(action.value)} in a Fiori tab is ${app === HOME_INTENT ? "the launchpad's home page" : `open ${app}`}` };
    }
    const op = fioriGridOp(action);
    if (!op) return undefined;
    for (const f of ui5) {
      const r = await this.ev(f)(ui5RowOf, { handle: String(action.id ?? ""), row: action.row as number }).catch(unlessFrozen<RowOf>(null));
      if (!r) continue;
      if ("why" in r) throw new ActionError(r.why);
      return { action: { do: op, id: r.id }, said: `grid row ${action.row} in a Fiori tab is ${op} on the row` };
    }
    throw new ActionError(`No table "${String(action.id ?? "")}" on this screen. Take the id from sap_look.`);
  }

  // ---- act

  /** A Web GUI app in the launchpad (Shell-startGUI): its frame's last act sent SAP nothing. */
  stayedInPage(): boolean {
    return this.inPage;
  }

  act(action: Action): Promise<string> {
    // What the page showed before is not given again after an action of the session's own, whatever the page says.
    this.seen.clear();
    this.actAt = this.page.url();
    this.actInFrame = false;
    // Every read of the page and every input to it in this action waits as long as the action: its "timeout" (s) when
    // it gives one, else the idle wait; minAnswerMs at least (SAP-235).
    const t = Number(action.timeout);
    this.waitMs = Number.isFinite(t) && t > 0 ? Math.min(Math.round(t * 1000), MAX_WAIT_MS) : this.options.idleTimeoutMs;
    // The requests that may change data are counted from here on: one after the input says SAP has the step.
    sapRequests(this.page);
    this.acting = { label: actionLabel(action), given: false, sent: 0 };
    return this.phases
      .time("act", async () => {
        // A person recording's listeners are told: this input is the server's (person.ts).
        const said = this.personAround ? await this.personAround(() => this.actNow(action)) : await this.actNow(action);
        // An answer read from a tab that stopped answering meanwhile is not what SAP did (SAP-235).
        notFrozen(this.page);
        return said;
      })
      .catch((e: unknown) => {
        throw this.sentOrNot(e);
      })
      .finally(() => {
        this.actAt = undefined;
        this.actInFrame = false;
        this.acting = undefined;
        this.waitMs = this.options.idleTimeoutMs;
      });
  }

  private async actNow(action: Action): Promise<string> {
    this.inPage = false;
    // Nothing is given to a tab known not to answer (SAP-235).
    await tabAnswers(this.page);
    // A step of the session's own may move it to another object or draft: the hand-over of Edit or Create is over. A
    // draft of that app on screen before the step is the one the user opened for it: claimed first.
    if (this.handedOver && !STAYS.has(action.do) && !(action.do === "key" && keyOf(action)?.risk === "read")) {
      const draft = await this.draftOn((await this.frames()).ui5).catch(() => undefined);
      if (draft) await this.claim(draft);
      this.handedOver = undefined;
    }
    await this.refuseLogon();
    // A tab the action opened is said, with its session: the screen below stays this tab's.
    const tabs = tabsOpenedBy(this.page);
    const known = tabs.length;
    // A click that did not go through in the server's own window, which was minimised and is shown again: once more.
    const said = await this.act0(action).catch(async (e: unknown) => {
      if (!(e instanceof WindowRestored)) throw e;
      // Only on the screen it was judged on: a popup that was held back while the window was minimised may be up now.
      await this.refuseLogon();
      if (await this.popupOpen((await this.frames()).ui5)) throw new ActionError(RESTORED_LOOK);
      return this.act0(action).catch((again: unknown) => {
        throw again instanceof WindowRestored ? new ActionError(RESTORED_LOOK) : again;
      });
    });
    if (tabs.length === known || /SAP opened another browser window/.test(said)) return said;
    return `${said}\n${await newTabsNote(tabs.slice(known))}`;
  }

  private async act0(action: Action): Promise<string> {
    // Leaving a draft (Back, the back button, another app) keeps it on the server: the answer says so.
    const leaves = action.do === "open" || (action.do === "key" && keyOf(action)?.name === "back") || ((action.do === "press" || action.do === "click") && LEAVES_PAGE.test(String(action.id ?? "").trim().replace(/^#/, "")));
    if (leaves) {
      const before = await this.draft();
      // Back is guarded where it goes to the launchpad (act1): in a Web GUI frame it is SAP's own F3.
      const said = action.do === "press" || action.do === "click" ? await this.leaving(action, () => this.act1(action)) : await this.act1(action);
      return before ? `${said}${leftDraftNote(before, await this.draft())}` : said;
    }
    return this.act1(action);
  }

  /**
   * Back, or the launchpad's back or home button: leaving an app with unsaved input the launchpad knows of raises its
   * browser question ("This page contains unsaved data ..."), which blocks the tab until it is answered (live S/4
   * 2026-12-19: Back hung more than 90 s, then every call said the tab does not answer). Whether the user's input is
   * lost is the user's to decide: with the launchpad's dirty flag on, nothing is pressed; a question that comes anyway
   * is answered Cancel (the app stays, nothing is lost), and said. Input that is the session's alone (wdaOwnOnly) is
   * the session's to discard: the question is answered OK, and said. Any other dialog is closed and said.
   */
  private async leaving(action: Action, run: () => Promise<string>): Promise<string> {
    const what = action.do === "key" ? "key Back" : `${action.do} ${String(action.id ?? "").slice(0, 80)}`;
    const own = this.wdaInput && this.wdaOwnOnly;
    if ((await this.launchpadDirty()) && !own) throw new ActionError(leaveText(what));
    const href = () => this.quick(() => this.page.mainFrame().evaluate(() => location.href).catch(() => undefined), 3000, undefined);
    const from = await href();
    const asked: string[] = [];
    const other: string[] = [];
    const onDialog = (d: Dialog) => {
      const text = d.message().replace(/\s+/g, " ").trim();
      // The leave question is a confirm (or the page's beforeunload); an alert closed is an OK.
      const leaveQuestion = d.type() === "confirm" || d.type() === "beforeunload";
      (leaveQuestion ? asked : other).push(text);
      void (leaveQuestion && own ? d.accept() : d.dismiss()).catch(() => {});
    };
    const listens = typeof this.page.on === "function" && typeof this.page.off === "function";
    if (listens) this.page.on("dialog", onDialog);
    let said: string;
    try {
      said = await run();
    } catch (e) {
      if (asked.length && !own) throw new ActionError(leaveText(what, asked));
      throw e;
    } finally {
      if (listens) this.page.off("dialog", onDialog);
    }
    const left = from !== undefined && (await href()) !== from;
    if (asked.length && !own && !left) throw new ActionError(leaveText(what, asked));
    if (left) this.wdaInput = this.wdaOwnOnly = false;
    const quote = (ds: string[]) => ds.map((d) => `"${d.slice(0, 160)}"`).join(", ");
    const notes = [
      asked.length && own ? `the launchpad asked ${quote(asked)}; the input in the app was the session's own (set since it was opened), so the server answered OK and that input was discarded` : "",
      asked.length && !own ? `the launchpad asked ${quote(asked)}; the server answered Cancel, yet the app was left` : "",
      other.length ? `the browser showed ${quote(other)} (closed by the server)` : "",
    ].filter(Boolean);
    return notes.length ? `${said} (${notes.join("; ")})` : said;
  }

  /** Does the launchpad's dirty flag say the app holds unsaved input? Only a flag that answers true counts. */
  private async launchpadDirty(): Promise<boolean> {
    const ask = () => {
      try {
        const c = (window as unknown as { sap?: { ushell?: { Container?: { getDirtyFlag?: () => unknown } } } }).sap?.ushell?.Container;
        return typeof c?.getDirtyFlag === "function" && c.getDirtyFlag() === true;
      } catch {
        return false;
      }
    };
    return this.quick(() => this.page.mainFrame().evaluate(ask).catch(() => false), 3000, false);
  }

  private async act1(action: Action): Promise<string> {
    if (action.do === "open") return this.open(action);
    const { ui5, webgui: wf, webdynpro: wd } = await this.frames();
    const wdf = await this.toWebdynpro(action, wd);
    if (wdf) {
      await this.checkedFrame();
      this.actInFrame = true;
      if (WDA_INPUT.has(action.do)) {
        if (!this.wdaInput) this.wdaOwnOnly = !(await this.launchpadDirty());
        this.wdaInput = true;
      }
      const note = await webdynproActInFrame(wdf, action);
      // Web Dynpro answered the step, then the page stopped answering (SAP-235): both said, and the step is not to be sent again.
      const since = await this.idleAfterFrame();
      if (since !== undefined) throw this.thenFrozen(note, since);
      return note;
    }
    const frame = await this.toWebgui(action, ui5, wf);
    if (frame) {
      await this.checkedFrame();
      this.actInFrame = true;
      const note = await webguiActInFrame(frame, action);
      this.inPage = webguiSessionOf(frame).stayedInPage;
      // SAP answered the step, then the page stopped answering (SAP-235): both said, and the step is not to be sent again.
      const since = await this.idleAfterFrame();
      if (since !== undefined) throw this.thenFrozen(note, since);
      return note;
    }
    if (WEBGUI_ONLY.has(action.do) && !fioriTreeHow(action)) {
      const as = await this.inFiori(action, ui5);
      if (as) return `${as.said}; ${await this.act0(as.action)}`;
      if (action.do === "tree") throw new ActionError(`"tree" on a Fiori tab opens or closes a node of a tree: {"do":"tree","id":"<row id>","how":"expand"} (or "collapse"); select or press the row for anything else.`);
      throw new ActionError(
        `"${action.do}" works on SAP GUI screens only; this Fiori tab shows none. Use ids from sap_look with set, press, select, check, combo, key, f4 or scroll; open an app with {"do":"open","app":"#Object-action"}.`,
      );
    }
    if (!ui5.length) throw new ActionError("SAPUI5 is not running in this tab (a logon page, or the app is still loading).");

    if (action.do === "key") {
      const k = keyOf(action);
      if (!k) throw unknownKey(action);
      if (k.name === "back") return await this.leaving(action, async () => `key Back: ${await this.back()}; ${await this.idle()}`);
      const popupBefore = await this.popupOpen(ui5);
      // The key goes where the focus is: an app's frame of another site does not answer for the launchpad's.
      const into = await this.focusedFrame(ui5);
      await this.give(into, () => this.page.keyboard.press(k.press));
      const idle = await this.idle();
      // Enter on a Scan button (it has the focus once set tabbed out of the field beside it) opens a scanner dialog: closed.
      return `key ${k.press}; ${idle}${popupBefore ? "" : await this.closeScanner()}`;
    }

    const cols = columnsAsked(action);
    const shown = cols ? await this.showColumns(action, cols, ui5) : undefined;
    if (shown !== undefined) return shown;

    const onRow = await this.onRow(action, ui5);
    if (onRow) return this.act1(onRow.action);

    const op = fioriTreeHow(action) ?? OPS[action.do];
    if (!op) throw new ActionError(`Unknown action "${action.do}" for Fiori. Use set, press (or click), dblclick, select, check, combo, key, f4, focus, scroll or open.`);
    const id = action.id ?? "";
    if (!id && op !== "scroll") throw new ActionError(`"${action.do}" needs the id of a control from sap_look.`);
    const value = op === "check" ? wantsOn(action.value) : op === "combo" || (op === "select" && action.value == null) ? (action.key ?? action.value) : action.value;
    // "to" is the shared word for where a scroll goes (SAP GUI, Web GUI); here it means the same as "how".
    const TO: Record<string, string> = { next: "down", prev: "up", first: "top", last: "bottom" };
    // A number: the row to scroll to (a table's), from 0.
    const how = action.how ?? (op === "scroll" && typeof action.to === "string" ? (TO[action.to] ?? (/^\d+$/.test(action.to) ? action.to : undefined)) : op === "scroll" && typeof action.to === "number" ? String(action.to) : undefined);
    const req: ControlRequest = { handle: id, op, ...(value !== undefined ? { value } : {}), ...(how ? { how } : {}) };
    let hit = await this.control(req, ui5);
    if (!hit) throw await this.noControl(id, ui5);
    let said = "";
    // A filter put in the filter bar first: drawn, then typed into (the same control: its id).
    if (hit.result.status === "SHOWN") {
      said = ` (${hit.result.note})`;
      await this.idle();
      hit = await this.control(req, ui5);
      if (!hit) throw await this.noControl(id, ui5);
      if (hit.result.status === "SHOWN") throw new ActionError(`Could not ${action.do} "${id}": it was put in the filter bar, but is not drawn there yet. Look at the screen, then set it again.`);
    }
    // A smart field that has drawn no input yet (UNDRAWN, brought into view): a moment to draw it, then asked again
    // (SAP-220, rel084 MD-05 r2). Nothing is done to it meanwhile.
    for (let i = 0; hit.result.status === "UNDRAWN" && i < UNDRAWN_TRIES; i++) {
      await this.page.waitForTimeout(UNDRAWN_STEP_MS);
      hit = (await this.control(req, ui5)) ?? hit;
    }
    if (hit.result.status === "UNDRAWN") throw new ActionError(`Could not ${action.do} "${id}" (${hit.result.note}): ${hit.result.why ?? "it has drawn no input"}.`);
    const { frame: f, result: r } = hit;
    // A smart link judged with writes off (assessHere): its navigation straight to its one app held before the press.
    const required = this.holdDirect.get(id);
    this.holdDirect.delete(id);
    // Its page is kept behind the one on show, or its header is collapsed: nothing tried, the call that works said (SAP-220).
    if (r.status === "HIDDEN") throw new ActionError(`Could not ${action.do} "${id}" (${r.note}): ${r.why ?? "it does not show"}.`);
    const hold = required !== undefined && (op === "click" || op === "dblclick") ? { id, required } : undefined;
    if (hold) {
      // A double click is held only where the reader clicks once (ui5Control's `single`): a second click is not held.
      const once = op === "click" || r.single === true;
      const armed = r.status === "TARGET" && once ? await this.ev(f)(ui5HoldDirect, { id: hold.id, on: true }).catch(unlessFrozen({ ok: false })) : { ok: false };
      if (!armed.ok && hold.required) {
        await this.ev(f)((attr: string) => document.querySelectorAll(`[${attr}]`).forEach((e) => e.removeAttribute(attr)), TARGET_ATTR).catch(() => {});
        throw new ActionError(`The smart link "${id}" was not pressed: its press may go straight to an app, and that could not be held on this page. Ask the user to press it, or open a display app of the object ({"do":"open","app":"<words>"} names the launchpad's apps).`);
      }
    }
    const addressBefore = route(this.page.url());
    const target = f.locator(`[${TARGET_ATTR}]`).first();
    // Not sent to a tab that stopped answering: a mark left there is taken off by the next action that marks.
    const unmark = () => this.ev(f)((attr: string) => document.querySelectorAll(`[${attr}]`).forEach((e) => e.removeAttribute(attr)), TARGET_ATTR).catch(() => {});
    const creates =
      (op === "click" || op === "dblclick") &&
      CREATES.test(`${id} ${r.note}`) &&
      !(await this.read(f, () => target.evaluate((e) => !!e.closest(".sapUxAPObjectPageLayout"), undefined, { timeout: 1000 })).catch(unlessFrozen(false)));
    try {
      switch (r.status) {
        case "DONE":
          break;
        case "TARGET":
          if (op === "fill") {
            // A text area has lines; an input has one, and the browser would drop the line breaks and join the words.
            const lines = await this.read(f, () => target.evaluate((e) => e.tagName === "TEXTAREA" || (e as HTMLElement).isContentEditable)).catch(unlessFrozen(false));
            const single = oneLine(r.text ?? (action.value == null ? "" : String(action.value)));
            if (!lines && single.had) said += ` (${ONE_LINE_NOTE})`;
            if (r.text !== undefined) said += ` (typed "${r.text}": a range, as the filter takes it)`;
            await this.give(f, () => target.fill(lines ? String(action.value ?? "") : single.text, { timeout: 8000 }), "fill");
            // Tab leaves the field, which is when UI5 takes the value; a search field searches on Enter.
            const key = r.enter || action.enter === true ? "Enter" : "Tab";
            try {
              await this.give(f, () => target.press(key, { timeout: 1500 }));
            } catch (e) {
              // UI5 drew the field again while it was filled (a date range that was cleared does), so the
              // element that was marked is gone: the focus is still in the field, and the key goes there. Not when
              // Playwright pressed the key on the field (its answer held the page): it has the key.
              if (e instanceof TabFrozen || inputReached(e) || (await this.read(f, () => target.count()).catch(unlessFrozen(1))) > 0) throw e;
              await this.give(f, () => this.page.keyboard.press(key));
            }
          } else if (op === "focus") await this.give(f, () => target.focus({ timeout: 8000 }));
          else if (op === "dblclick" && !r.single) await this.give(f, () => target.dblclick({ timeout: 8000 }), "click");
          else await this.give(f, () => target.click({ timeout: 8000 }), "click");
          break;
        case "TWOSTEP":
          if (op === "f4") {
            await this.give(f, () => target.focus({ timeout: 8000 }));
            await this.give(f, () => this.page.keyboard.press("F4"));
          } else {
            // A dropdown the API cannot set: open it, then pick the entry by its text.
            await this.give(f, () => target.click({ timeout: 8000 }), "click");
            await this.page.waitForTimeout(500);
            // The dropdown's own entries: the list is a popover (tokens of a filter field are "options" too).
            const inList = f.locator(".sapMPopover").filter({ visible: true }).getByRole("option").filter({ visible: true });
            const options = (await this.read(f, () => inList.count()).catch(unlessFrozen(0))) > 0 ? inList : f.getByRole("option").filter({ visible: true });
            const wanted = String(value ?? "").trim();
            if (!wanted) {
              // No entry named: say what the list holds and choose nothing.
              const texts = (await this.read(f, () => options.allInnerTexts()).catch(unlessFrozen([] as string[]))).map((t) => t.replace(/\s+/g, " ").trim()).filter(Boolean);
              await this.give(f, () => this.page.keyboard.press("Escape"));
              await unmark();
              return `combo ${r.note}: nothing chosen. Entries: ${texts.slice(0, 60).join(" | ") || "(none shown)"}${texts.length > 60 ? ` ... (${texts.length} in all)` : ""}; ${await this.idle()}`;
            }
            const texts = await this.read(f, () => options.allInnerTexts()).catch(unlessFrozen([] as string[]));
            const picked = pickEntry(texts, wanted);
            if (typeof picked !== "number") {
              const shown = texts.map(normText).filter(Boolean);
              await this.give(f, () => this.page.keyboard.press("Escape"));
              throw new ActionError(
                picked.length
                  ? `"${wanted}" names more than one entry in ${r.note}: ${picked.slice(0, 20).join(" | ")}. Give the entry's whole text.`
                  : `no entry "${wanted}" in ${r.note}. Entries: ${shown.slice(0, 60).join(" | ") || "(none shown)"}`,
              );
            }
            await this.give(f, () => options.nth(picked).click({ timeout: 8000 }));
          }
          break;
        case "FOCUSENTER":
          // A row with no free place to click: Enter on the row is its press.
          await this.give(f, () => target.focus({ timeout: 8000 }));
          await this.give(f, () => this.page.keyboard.press("Enter"));
          break;
        case "SEVERAL":
          throw severalControls(id, r.several ?? [], r.kept);
        case "NOITEM":
        case "DISABLED":
        case "NOTFIT":
        case "NODOM":
          throw new ActionError(r.note);
        default:
          throw new ActionError(`Could not act on "${id}": ${r.status} ${r.note}`);
      }
    } catch (e) {
      if (e instanceof ActionError) throw e;
      const m = (e as Error).message.split("\n")[0] ?? "";
      if (!/Timeout/.test(m)) throw new ActionError(`Could not ${action.do} "${id}" (${r.note}): ${m}`);
      // The page may have taken the input and held its script meanwhile (a Save that waits for SAP, SAP-235): it is
      // asked within the action's wait (TabFrozen when it does not answer), and a request that left since says SAP has
      // the step. "Could not" would be untrue then, and the agent would send it again.
      // Covered: by a popup only when one is open (bench 2026-12-06, FIN-04: "a popup may be open" sent the agent looking for none).
      const popup = (await Promise.all(ui5.map((x) => this.ev(x)(ui5PopupOpen).catch(unlessFrozen(false))))).some(Boolean);
      if (this.acting?.reached && this.requested()) throw new SentAnswer(takenLateText(this.acting.label, false));
      if (await this.quick(() => this.page.mainFrame().evaluate(companionTour).catch(() => false), 5000, false))
        throw new ActionError(`Could not ${action.do} "${id}" (${r.note}): SAP Companion's Quick Tour covers the page. Ask the user to close it with its own Close button (Escape does not close it), then try again.`);
      // Or the window is minimised (GitHub #137): Chrome paints nothing there, so nothing can be clicked.
      const win = popup ? "shown" : await windowCheck(this.page);
      // Tried once more only when nothing went to the page: the first input of the step, Playwright never got to perform
      // it, and no request left after it.
      if (win === "restored") throw (r.status === "TARGET" || r.status === "FOCUSENTER") && !inputReached(e) && !this.requested() ? new WindowRestored() : new ActionError(RESTORED_LOOK);
      if (win === "minimised") throw new ActionError(`Could not ${action.do} "${id}" (${r.note}). ${windowNote(win)}`);
      // The page took an input Playwright gave it, after the input's own limit, and no request went after it: what it
      // did is on the screen, not "could not".
      if (this.acting?.reached) throw new SentAnswer(reachedLateText(this.acting.label));
      const hint = windowNote(win);
      // A popup covers it only when it is outside the popup on top (field test 2026-12-12, F7: a row of the value help
      // itself was said to be covered by that value help).
      const covered = popup && !(await this.read(f, () => target.evaluate(ui5InTopPopup, undefined, { timeout: 1000 })).catch(unlessFrozen(false)));
      const named = covered ? popupInTheWay(await this.look({ compact: true }).catch(() => "")) : undefined;
      // Why it does not show, asked of the page now (SAP-220): its page kept behind the one on show, its header
      // collapsed; and whether it holds controls ("act on a control it holds"
      // named no call that works for a button: field tests 2026-12-12/13, ten presses of search results).
      const asked = covered ? null : await this.ev(f)(ui5Control, { handle: id, op: "why" } as ControlRequest).catch(unlessFrozen(null));
      const inside = asked?.holds === false ? `look at it again (sap_look {"id":"${id}"}): it may be in a part of the page that is closed or not drawn yet` : `act on a control it holds (sap_look {"id":"${id}"} lists them)`;
      const why = covered
        ? named
          ? `a popup covers it: ${named}; answer or close it first`
          : "a popup covers it; answer or close the popup first"
        : asked?.why
          ? asked.why
          : /Table|List|Tree/.test(r.note) && typeof action.row !== "number"
            ? `${popup ? "it is in the popup on top, but" : "no popup is open;"} name a row: {"do":"${action.do}","id":"${id}","row":0}`
            : popup
              ? `it is in the popup on top, but hidden or not ready: ${inside}`
              : `it is hidden or not ready, and no popup is open: ${inside}`;
      throw new ActionError(`Could not ${action.do} "${id}" (${r.note}): ${why}.${hint ? ` ${hint}` : ""}`);
    } finally {
      await unmark();
    }
    let idle = await this.idle();
    // A press's route may begin after the autowaiter said idle (a timer it does not count, the launchpad resolving an
    // intent): its address is watched as long as the fixed wait it left out lasted, counted from when UI5 had nothing
    // more to wait for. The time the page's hold alone then kept the wait going (heldMs) is part of it: a route that
    // began in that time is in the address now, and routeSettled reads it first. After a wait that work ended (a
    // request that took longer than the hold), the whole watch: a route may begin when the request has ended, as it
    // may after a press. The watch dates from waits that ended 100 ms after a press; in the timing samples of builds
    // that waited a second after one (2026-12-17/18, 989 presses) it first saw no route, and 528 presses paid its
    // 300 ms.
    if (op === "click" || op === "dblclick") {
      const grace = this.settledFast ? Math.max(0, SETTLE_FIXED_MS - this.heldMs) : 0;
      idle = await this.phases.time("route", () => this.routeSettled(addressBefore, creates, idle, grace));
    }
    if (r.edit) idle += await this.editReady(f);
    if (r.section) idle = await this.onSection(f, r.section, idle);
    if (hold) {
      const back = await this.ev(f)(ui5HoldDirect, { id: hold.id, on: false }).catch(unlessFrozen({ ok: false } as { ok: boolean; held?: string[] }));
      const to = back.held?.[0] ? appOf(back.held[0])?.replace(/\?.*$/, "") : undefined;
      if (to) said += ` (it would have gone straight to ${to}, its one app: its popover shows it instead; its link is judged when pressed)`;
    }
    // A table's own Settings button opened its settings: their list shows a few of its columns, and one call ticks
    // columns by title there and confirms (0.9.0 hunt: 5 of 9 runs that opened View Settings came by this button).
    if (op === "click" && /.-(?:btnPersonalisation|settings)$/.test(id)) said += await this.columnsHint(id.replace(/-(?:btnPersonalisation|settings)$/, ""), ui5).catch(() => "");
    return `${action.do} ${r.note}${said}; ${idle}`;
  }

  /**
   * After a press of a table's Settings button: the call that shows columns by title, when its settings are open on
   * their list of columns. Not on a table that saves its settings at once: there the agent ticks, and OK is the user's.
   */
  private async columnsHint(table: string, ui5: Frame[]): Promise<string> {
    const s = (await this.columnSettings(table, ui5))?.s;
    const handle = s?.what.split(" #")[1];
    if (!s?.dialog?.rows || !handle || (s.keeps !== "view" && s.keeps !== "page")) return "";
    return ` (columns by title in one call: {"do":"select","id":${JSON.stringify(handle)},"col":"<title>, <title>"} ticks them here and presses OK)`;
  }

  /**
   * After a press that moves the app to another route (Create opens a new draft's page, and the address changes again
   * as the draft gets its keys): until the address has stayed the same for ROUTE_QUIET_MS, then idle again; at most
   * ROUTE_MAX_MS. A list's Create button (`creates`) is watched ROUTE_START_MS for its route to begin, a popup ending it.
   * Gate 2026-12-08 P9: press("addEntry") answered idle after 100 ms while the draft's address still changed, and
   * the next Enter was refused as "the screen changed after it was judged" (that refusal stays). Any press is
   * watched `graceMs` for its route to begin: less by the time the page's hold alone kept the wait going (act1).
   */
  private async routeSettled(before: string, creates: boolean, idle: string, graceMs = 0): Promise<string> {
    const t0 = Date.now();
    let last = route(this.page.url());
    let since = last === before ? 0 : t0;
    for (;;) {
      const now = Date.now();
      if (since && now - since >= ROUTE_QUIET_MS) break;
      if (!since && (creates ? now - t0 >= ROUTE_START_MS : now - t0 >= graceMs)) return idle;
      if (now - t0 >= ROUTE_MAX_MS) break;
      if (!since && creates) {
        const { ui5 } = await this.frames();
        if (await this.popupOpen(ui5)) return idle;
      }
      await this.page.waitForTimeout(150);
      const at = route(this.page.url());
      if (at !== last) {
        last = at;
        since = Date.now();
      }
    }
    return this.idle();
  }

  /**
   * After Edit: until the page is open for input (its fields drawn as inputs), so that a set after it in the same call
   * finds them; at most 15 s. A question Edit asks (a popup) ends the wait. What the answer adds; "" when ready.
   */
  private async editReady(f: Frame): Promise<string> {
    const until = Date.now() + 15_000;
    for (;;) {
      const s = await this.quick(() => f.evaluate(ui5EditState).catch(() => "none" as const), 3000, "none" as const);
      if (s !== "display") return "";
      if (Date.now() > until) return "; the page is not in edit mode yet (waited 15 s): look before you set its fields";
      await this.page.waitForTimeout(300);
      await this.idle(5000);
    }
  }

  /**
   * After select of a section: content drawn above it as the page scrolled (lazy loading) can push it down; it is
   * scrolled to again until it stays, at most 3 times, so that the view (and a look after it in the same call) starts
   * at the section.
   */
  private async onSection(f: Frame, id: string, idle: string): Promise<string> {
    for (let k = 0; k < 3; k++) {
      const at = await this.quick(() => f.evaluate(ui5SectionPlace, id).catch(() => "gone" as const), 3000, "gone" as const);
      if (at !== "moved") break;
      idle = await this.idle(5000);
    }
    return idle;
  }

  /** A table's own column settings (ui5Control "columns"), with the table's whole id: undefined when the id names no table here. */
  private async columnSettings(id: string, ui5: Frame[]): Promise<{ id: string; s: ColumnSettings } | undefined> {
    const hit = await this.control({ handle: id, op: "columns" }, ui5);
    if (hit?.result.status === "SEVERAL") throw severalControls(id, hit.result.several ?? [], hit.result.kept);
    return hit?.result.columns && hit.result.id ? { id: hit.result.id, s: hit.result.columns } : undefined;
  }

  /**
   * select with a table's id and "col" (columnsAsked): the columns named are shown as a person shows them, in the
   * table's own settings: its Settings button, a tick on each column's row, OK (0.9.0 hunt: agents walked that dialog
   * one step a turn, 4 or 5 turns after a read by column). Each step is judged first by the rules that judge it when the agent
   * sends it alone, and is not run when they say it may write: only the OK of a table that saves its settings at once
   * may, as the whole call was judged a write for it (risk.ts assessColumns). No name fits: Cancel, and the error
   * names the columns that come close. With the table's settings open already, it goes on in them, and they are the
   * agent's work: a row ticked there is not taken for a column shown (OK confirms it), a search typed there hides
   * rows (a name not listed is said to be hidden, and no part of a title is guessed), and they are never closed with
   * Cancel (review of #344: a tick made by hand was answered "already shown" and lost). Undefined when the id names
   * no table: the action is a select as before.
   */
  private async showColumns(action: Action, titles: string[], ui5: Frame[]): Promise<string | undefined> {
    let table = await this.columnSettings(String(action.id), ui5);
    if (!table) return undefined;
    const why = columnsRefusal(action, table.s);
    if (why) throw new ActionError(why);
    const { what, keeps } = table.s;
    // The guard judged this call a write (a table that saves its settings at once) and let it run: only then is that
    // table's OK pressed. A call it judged a change of the view presses no OK that saves.
    const judgedAs = this.columnsJudged.get(table.id);
    this.columnsJudged.delete(table.id);
    const mayWrite = (judgedAs === "server" || judgedAs === "unknown") && (keeps === "server" || keeps === "unknown");
    const quoted = (names: string[]) => names.map((n) => `"${n}"`).join(", ");
    const step = async (a: Action, said: string): Promise<void> => {
      const judged = await this.assessHere(a, { writes: "off" });
      if (judged.risk === "commit" && !(mayWrite && (judged as { rule?: string }).rule === SAVES_SETTINGS_RULE)) throw new ActionError(`The columns of ${what} were not shown: ${said} was not pressed, as it may write (${judged.reason}).`);
      await this.act1(a);
    };
    let opened = false;
    if (!table.s.dialog) {
      if (await this.popupOpen(ui5)) throw new ActionError(`The columns of ${what} were not shown: a popup is open, and it is not this table's settings. Answer or close it first.`);
      await step({ do: "press", id: table.s.button as string }, "its Settings button").catch((e: unknown) => {
        throw e instanceof ActionError && !e.message.startsWith("The columns of") ? new ActionError(`The columns of ${what} were not shown: its Settings button could not be pressed (${e.message})`) : e;
      });
      opened = true;
      // UI5 builds the dialog after the press (its panels are loaded then): until its list of columns is drawn. A
      // popup that is not this table's settings (an older UI5's, an app's own) ends the wait sooner.
      for (let k = 0; k < SETTINGS_DIALOG_MS / SETTINGS_POLL_MS; k++) {
        table = (await this.columnSettings(table.id, ui5)) ?? table;
        if (table.s.dialog?.rows || (!table.s.dialog && k >= 10 && (await this.popupOpen(ui5)))) break;
        await this.page.waitForTimeout(SETTINGS_POLL_MS);
      }
      if (!table.s.dialog)
        throw new ActionError(
          (await this.popupOpen(ui5))
            ? `The Settings button of ${what} was pressed, and the popup it opened is no settings dialog this server knows; no column was shown. Tick the columns there and press OK yourself (sap_look shows it).`
            : `The Settings button of ${what} was pressed, but its settings did not open within ${SETTINGS_DIALOG_MS / 1000} s; no column was shown. Look at the screen.`,
        );
    }
    const d = table.s.dialog;
    if (!d?.rows || !d.ok || !d.cancel) {
      // Settings this call opened are closed again; settings the agent opened stay as it left them.
      const closed = opened && d?.cancel ? await this.act1({ do: "press", id: d.cancel }).then(() => true, () => false) : false;
      throw new ActionError(
        closed
          ? `The settings of ${what} did not open on their list of columns; no column was shown, and they were closed again. Press its Settings button, select the Columns tab there, tick the columns and press OK.`
          : `The settings of ${what} are open, but not on their list of columns; no column was shown. Select the Columns tab there and send this again, or tick the columns and press OK yourself (sap_look shows the dialog).`,
      );
    }
    // A list that does not show every column (a search typed there, "Show Selected"): only a whole title names one.
    const { tick, already, missing } = pickColumns(d.rows, titles.slice(0, MAX_COLUMNS), !!d.hidden);
    const listed = d.rows.length;
    const close = (m: { name: string; near: string[] }) => `"${m.name}" (its settings have ${m.near.length ? m.near.join(" | ") : "no column of those words"})`;
    const partly = d.more ? ` Its list has ${d.more} more columns it has not loaded: search in the table's settings for those.` : "";
    if (!tick.length && (opened || !already.length)) {
      // Settings this call opened are closed again; settings the agent opened stay as it left them, with its ticks.
      if (opened) await step({ do: "press", id: d.cancel }, "Cancel");
      if (!missing.length) return `select ${what} columns ${quoted(already)}: already shown; nothing was changed`;
      const left = opened ? "nothing was changed (its settings were closed again)" : "nothing was changed, and its settings are still open as you left them";
      if (d.hidden)
        throw new ActionError(
          `No column ${quoted(missing.map((m) => m.name))} among the ${listed} rows the settings of ${what} list now: a search or "Show Selected" there hides ${d.hidden} others; ${left}. ${opened ? "Send this again" : "Clear the search there (or press its Cancel) and send this again"}.`,
        );
      const lists = opened && table.s.button ? ` ({"do":"press","id":${JSON.stringify(table.s.button.split(/--|::/).pop())}} opens them)` : "";
      throw new ActionError(`No column ${missing.map(close).join(", ")} in the settings of ${what}; ${left}. Name a column by its title in those settings${lists}.${partly}`);
    }
    const ticked: string[] = [];
    try {
      for (const r of tick) {
        await step({ do: "check", id: r.id, value: true }, `the row "${r.title}"`);
        ticked.push(r.title);
      }
      await step({ do: "press", id: d.ok }, "OK");
    } catch (e) {
      if (!(e instanceof ActionError)) throw e;
      // Not half done: settings this call opened are closed again, so the table is as it was. Settings the agent
      // opened hold its own ticks too: they stay open, and the error names the rows this call ticked.
      const closed =
        opened &&
        (await this.act1({ do: "press", id: d.cancel }).then(
          () => true,
          () => false,
        ));
      const still = opened ? "The table's settings may still be open: look at the screen." : `The table's settings are still open as you left them${ticked.length ? `, with ${quoted(ticked)} ticked by this call` : ""}.`;
      throw new ActionError(`${e.message} ${closed ? "The table's settings were closed again with Cancel; nothing was changed." : still}`);
    }
    // The dialog closes, and the table asks SAP for the new columns' cells: waited for when OK's own wait ended before it closed.
    let idle = "";
    for (let k = 0; k < SETTINGS_DIALOG_MS / SETTINGS_POLL_MS && (await this.columnSettings(table.id, ui5))?.s.dialog; k++) {
      await this.page.waitForTimeout(SETTINGS_POLL_MS);
      idle = "wait";
    }
    if (idle) idle = `; ${await this.idle()}`;
    const kept = keeps === "view" ? "the view is changed, not saved" : keeps === "page" ? "kept on the page only, not saved" : "saved for the user on the server, as this table keeps its settings";
    // The settings are closed now: a name a search hid there is sent again, and the next call lists every column.
    const over = titles.length > MAX_COLUMNS ? `; not tried: ${quoted(titles.slice(MAX_COLUMNS))} (${MAX_COLUMNS} columns a call: send those again)` : "";
    const not = `${!missing.length ? "" : d.hidden ? `; not shown: ${quoted(missing.map((m) => m.name))} (not among the ${listed} rows its settings listed: a search or "Show Selected" there hid ${d.hidden} others; send those again)` : `; not shown: ${missing.map(close).join(", ")}`}${over}`;
    // In settings the agent opened, a ticked row is the agent's tick or a column shown before: OK confirmed it.
    if (!tick.length) return `select ${what} columns ${quoted(already)}: ticked in its open settings already; OK pressed, which shows what is ticked there (${keeps === "view" ? "a change of the view is not saved" : kept})${not}${idle}`;
    const rest = `${already.length ? `; ${opened ? "already shown" : "ticked there already"}: ${quoted(already)}` : ""}${not}`;
    return `select ${what} columns ${quoted(tick.map((r) => r.title))}: shown (ticked in the table's settings, OK pressed; ${kept})${rest}${idle}`;
  }

  /**
   * select, press, click, dblclick or check with the id of a table or a list and "row" (from 0): the same action on that
   * row's id, as the view lists the row. Undefined when the action names no row, or the id is no table or list here.
   * assess and act both go through it, so the row judged is the row acted on.
   */
  private async onRow(action: Action, ui5: Frame[]): Promise<{ action: Action; table?: string } | undefined> {
    if (typeof action.row !== "number" || !ROW_VERBS.has(action.do) || !action.id) return undefined;
    for (const f of ui5) {
      const r = await this.ev(f)(ui5RowOf, { handle: String(action.id), row: action.row, ...(action.col !== undefined ? { col: String(action.col) } : {}) }).catch(unlessFrozen<RowOf>(null));
      if (!r) continue;
      if ("why" in r) {
        if (/is not a table or a list$/.test(r.why)) return undefined;
        throw new ActionError(r.why);
      }
      const { row: _row, col: _col, ...rest } = action;
      return { action: { ...rest, id: r.id }, ...(r.table ? { table: r.table } : {}) };
    }
    return undefined;
  }

  /** The UI5 frame that has the focus: an app's frame (its iframe is the active element around it), else the top frame. */
  private async focusedFrame(ui5: Frame[]): Promise<Frame> {
    const top = this.page.mainFrame();
    for (const f of ui5) if (f !== top && (await focusIn([f]))) return f;
    return top;
  }

  private async popupOpen(ui5: Frame[]): Promise<boolean> {
    for (const f of ui5) if (await this.ev(f)(ui5PopupOpen).catch(unlessFrozen(false))) return true;
    return false;
  }

  /** Closes SAPUI5's barcode scanner dialog when that runs no app code (ui5CloseScanner); what the answer says of it. */
  private async closeScanner(): Promise<string> {
    const { ui5 } = await this.frames();
    for (const f of ui5) {
      if ((await this.quick(() => f.evaluate(ui5CloseScanner).catch(() => "NONE" as const), 3000, "NONE" as const)) !== "CLOSED") continue;
      return `; a "Scan a Barcode" dialog was open: closed, nothing scanned; ${await this.idle()}`;
    }
    return "";
  }

  /** Opens a launchpad app by its intent: the launchpad's own hash, on the page the tab is on. */
  private async open(action: Action): Promise<string> {
    const wda = await this.startWda(action);
    const asked = wda ?? intentOf(action.app);
    // "config" opens a Web Dynpro app's configuration: here only in the Shell-startWDA intent judged with it (asJudged).
    const conf = typeof action.config === "string" ? `&sap-ui2-wd-conf-id=${action.config.trim().toUpperCase()}` : undefined;
    if (!wda && conf !== undefined && !(asked && /^#?Shell-startWDA\?/i.test(asked) && asked.toUpperCase().endsWith(conf.toUpperCase()))) throw new ActionError(CONFIG_HELP);
    if (!asked) throw new ActionError(OPEN_HELP);
    const app = asked;
    const key = action.key;
    // The open may write (judged so: edit mode, a function code, a target mapping that starts the app writing; it runs
    // with writes on only): its answer never says that nothing was changed, and the object's draft is where it lands.
    const mayWrite = this.openMayWrite(action, asked);
    // The object an address names, if any: where the open lands is checked (openedAddress).
    const object = !wda && key === undefined ? addressObject(asked) : undefined;
    // A browser dialog the open raised blocks the page, and every read of it, until it is answered: "Invalid
    // transaction code" for a word Shell-startGUI took for a transaction (0.7.2 release check: two runs hung 900 s).
    // Dismissed (OK of an alert, Cancel of a question: nothing is left or confirmed) and said.
    const dialogs: string[] = [];
    let seen: () => void = () => {};
    const dialogSeen = new Promise<void>((r) => (seen = r));
    const onDialog = (d: Dialog) => {
      dialogs.push(d.message().replace(/\s+/g, " ").trim());
      void d.dismiss().catch(() => {});
      seen();
    };
    const listens = typeof this.page.on === "function" && typeof this.page.off === "function";
    if (listens) this.page.on("dialog", onDialog);
    try {
      // SAP GUI for HTML raises its dialog a moment after the address changed (0.6 s in the lab), maybe after the page looks idle.
      const late = async (from: number) => {
        const left = DIALOG_GRACE_MS - (Date.now() - from);
        if (!dialogs.length && left > 0 && /^#?Shell-startGUI\b/i.test(app)) await Promise.race([dialogSeen, new Promise((res) => setTimeout(res, left))]);
      };
      if (isFresh(action)) {
        const said = await this.openFresh(app, dialogs, dialogSeen, late);
        if (said === undefined) return await this.afterDialog(action, app, dialogs.filter(Boolean));
        const wdaApp = /^#?Shell-startWDA\?/i.test(app);
        if (key !== undefined && !wdaApp) return await this.openObject(app, key as string | Record<string, string>, mayWrite);
        const reopened = object && !wdaApp ? await this.openedAddress(asked, object, mayWrite) : undefined;
        return reopened ?? `${said}${wdaApp ? wdaKeyNote(action) : ""}`;
      }
      // The PAGE line's address of an object (no draft keys, SAP-256), its app on screen: the object's route read from
      // the app first, and opened alone when the app needs the draft keys the address leaves out.
      if (object && this.reopens(object, mayWrite)) {
        const link = await this.quick(() => this.page.mainFrame().evaluate(ui5DeepLink, { intent: object.intent, key: object.key as string | Record<string, string>, set: object.set }), 20_000, { wait: true } as DeepLink);
        if ("route" in link && /\bIsActiveEntity=/.test(link.route)) {
          const r = await this.openRoute(object.intent, link, mayWrite);
          if ("said" in r) return r.said;
        }
      }
      const before = await this.quick(() => this.page.mainFrame().evaluate(ui5CurrentApp).catch((): CurrentApp | undefined => undefined), 3000, undefined);
      // The launchpad's own open, within the action's wait: one that does not answer may still run (TabFrozen says so).
      const openOn = (hash: string) => this.give(this.page.mainFrame(), () => this.page.mainFrame().evaluate(ui5Open, hash)).catch(unlessFrozen("NOANSWER" as const));
      let r = await openOn(app);
      // A Web Dynpro app on screen stays at the object it shows, and the launchpad does not start it again for the same
      // address (0.8.2 release check: "already on screen", then a call more for Back). Started again at its first screen
      // as Back and open do it: the launchpad home, then the app.
      let again = false;
      // Only when nothing can be lost by it (as for a reload below): no input the launchpad knows of, none the session
      // put in the app since it was opened, and no popup. Else the app stays, and the answer says how to start it again.
      let kept: string | undefined;
      if (r === "SAME" && /^#?Shell-startWDA\?/i.test(app)) kept = await this.keepsWda(before);
      if (r === "SAME" && /^#?Shell-startWDA\?/i.test(app) && kept === undefined) {
        if ((await openOn("#Shell-home")) === "OK") {
          await this.idle().catch(unlessFrozen(""));
          if (!dialogs.length) {
            r = await openOn(app);
            again = r === "OK";
          }
        }
      }
      const opened = Date.now();
      if (r === "NOSHELL") throw new ActionError("open works in a Fiori launchpad tab only; this tab runs no launchpad. In a Web GUI tab use okcode.");
      if (r === "NOANSWER") await late(opened);
      if (r === "NOANSWER" && !dialogs.length) throw new ActionError("The launchpad could not take the open, so nothing was opened. Look at the screen, then try again.");
      // Bounded: a page that stops answering does not hold the call; a dialog ends the wait (a moment for SAP to
      // finish what it does once it is closed). An error of the wait (the logon expired) is said as it is.
      let timer: ReturnType<typeof setTimeout> | undefined;
      const idling = this.idle();
      // A wait that ends after the race (a dialog, the time limit) fails unheard.
      idling.catch(() => {});
      const note = await Promise.race([
        idling,
        dialogSeen.then(() => ""),
        new Promise<string>((r) => (timer = setTimeout(() => r("busy: the launchpad did not finish loading the app"), this.options.idleTimeoutMs + 10_000))),
      ]).finally(() => clearTimeout(timer));
      await late(opened);
      if (dialogs.length) {
        return await this.afterDialog(action, app, dialogs);
      }
      // The launchpad did not open the app (it opens none after a failed Web GUI start): the tab reloaded at its address,
      // when nothing on screen can be lost by it; else the way out is said.
      let reloaded: string | undefined;
      // Also an address the launchpad already holds while it shows its home page (a "has not opened" before).
      if (before && ((r === "OK" && (await this.notOpenedNow(app, before))) || (r === "SAME" && notOpened(app, before, before)))) {
        const after = await this.quick(() => this.page.mainFrame().evaluate(ui5CurrentApp).catch((): CurrentApp | undefined => undefined), 3000, undefined);
        const { ui5 } = await this.frames();
        if (!after || (!after.home && after.dirty) || (await this.popupOpen(ui5)))
          throw new ActionError(`open ${app}: the launchpad did not open it; it still shows ${after?.home ? "its home page" : "the app before it"}, which may hold unsaved input, so the tab was not reloaded. ${STUCK(app)}`);
        const reloadedAt = Date.now();
        reloaded = await this.reloadAt(app);
        // A Web GUI start SAP answers with its dialog again, in the reloaded tab: said as that dialog.
        await late(reloadedAt);
        if (dialogs.length) {
          const tcode = startGuiTcodes(app)?.[0];
          if (tcode && NO_TRANSACTION.test(dialogs.join(" "))) this.noTcode().add(tcode.toUpperCase());
          throw new ActionError(openDialogText(app, dialogs));
        }
        if (reloaded === undefined) throw new ActionError(`open ${app}: the launchpad did not open it, not even in the tab reloaded at its address. ${STUCK(app)}`);
      }
      // The app on screen was left: the session's input in it went with it.
      if (r === "OK" || again || reloaded !== undefined) this.wdaInput = this.wdaOwnOnly = false;
      // A Web Dynpro app opens at its first screen: a key the agent gave with its name is said as not used (SAP-176).
      const at = /^#?Shell-startWDA\?/i.test(app) ? `${app}${wdaKeyNote(action)}` : app;
      if (key !== undefined && at === app) return await this.openObject(app, key as string | Record<string, string>, mayWrite);
      // An object's address: the page shows that object, else the answer says what it shows instead (thrown: a batch
      // stops here, before an action meant for that object acts on another).
      const reopened = object && (r !== "SAME" || reloaded !== undefined) && !again ? await this.openedAddress(at, object, mayWrite) : undefined;
      if (reopened !== undefined) return reopened;
      if (reloaded !== undefined) return `open ${at}: the launchpad did not open it and stayed where it was (it opens no app after a failed start), so the tab was reloaded at its address; ${reloaded}`;
      if (again) return `open ${at}: the app was already on screen, so it was started again at its first screen (by way of the launchpad home); ${note}`;
      if (kept !== undefined && r === "SAME") return `open ${at}: this app is already on screen, and was not started again: ${kept}; ${note}`;
      return r === "SAME" ? `open ${at}: this app is already on screen; ${note}` : `open ${at}; ${note}`;
    } finally {
      if (listens) this.page.off("dialog", onDialog);
    }
  }

  /** How long open with a key waits for the app to start (ui5DeepLink), then for its list's filter bar (ui5FilterList). Tests shorten them. */
  keyWaitMs = { start: 20_000, filter: 10_000 };

  /** SAP answered an open with a dialog, dismissed by now: the application judged with it (`orApp`) is opened, else what the dialog said is the error. */
  private async afterDialog(action: Action, app: string, dialogs: string[]): Promise<string> {
    // SAP finishes what it does once the dialog is closed (the launchpad goes home) before the screen is read.
    await new Promise((res) => setTimeout(res, 1000));
    // A name that is no transaction, judged with the Web Dynpro application of that name (orApp, SAP-139): that one.
    const or = orAppOf(action);
    const tcode = startGuiTcodes(app)?.[0];
    if (tcode && NO_TRANSACTION.test(dialogs.join(" "))) this.noTcode().add(tcode.toUpperCase());
    if (or && tcode && NO_TRANSACTION.test(dialogs.join(" "))) {
      // After that start the launchpad opens no app, whatever the address, until the tab is reloaded (live
      // 2026-12-19, 3 of 3): the tab is reloaded at the application's address, which the launchpad then starts.
      // The app shown before was left for the transaction already.
      const said = await this.reloadAt(or);
      if (said === undefined) throw new ActionError(`${tcode} is no transaction of this system (SAP: "${dialogs[0]}"). ${STUCK(or)}`);
      this.wdaInput = this.wdaOwnOnly = false;
      return `${tcode} is no transaction of this system (SAP: "${dialogs[0]}"), so it was opened as the Web Dynpro application, in the tab reloaded at its address (after a failed transaction start the launchpad opens no app until then): open ${or}${wdaKeyNote(action)}; ${said}`;
    }
    throw new ActionError(openDialogText(app, dialogs));
  }

  /**
   * The clean start of a replay (guard.ts asFresh): the tab reloaded at the app's address, so the app's filters, tokens
   * and popups, and the apps the launchpad kept, are gone. Input the launchpad knows of is the user's to keep or lose:
   * nothing is reloaded then, nor when the page asks before it goes (the question is dismissed, the page stays).
   * Undefined when SAP answered with a dialog (dismissed): afterDialog says it.
   */
  private async openFresh(app: string, dialogs: string[], dialogSeen: Promise<void>, late: (from: number) => Promise<void>): Promise<string | undefined> {
    const top = this.page.mainFrame();
    const kept = `open ${app}: the page holds unsaved input, which a fresh start would lose, so nothing was opened. Save or discard that input first (the user decides), then run it again.`;
    const shell = await this.quick(() => top.evaluate(() => !!(window as unknown as { sap?: { ushell?: { Container?: unknown } } }).sap?.ushell?.Container).catch(() => false), 3000, false);
    if (!shell) throw new ActionError("open works in a Fiori launchpad tab only; this tab runs no launchpad.");
    if (await this.launchpadDirty()) throw new ActionError(kept);
    const was = await this.ev(top)(() => location.hash).catch(unlessFrozen(""));
    const reload = this.reloadAt(app);
    // Ends unheard when a dialog came first.
    reload.catch(() => {});
    const from = Date.now();
    const note = await Promise.race([reload, dialogSeen.then(() => undefined)]);
    await late(from);
    if (dialogs.length) {
      if (dialogs.some(Boolean)) return undefined;
      // The page's own question before it goes has no text: the page stayed, and gets its address back.
      await this.quick(() => top.evaluate((h) => history.replaceState(history.state, "", h || "#"), was).catch(() => {}), 3000, undefined);
      throw new ActionError(kept);
    }
    if (note === undefined) throw new ActionError(`open ${app}: the launchpad did not open it in the tab reloaded at its address. ${STUCK(app)}`);
    this.wdaInput = this.wdaOwnOnly = false;
    return `open ${app}, in the tab reloaded at its address; ${note}`;
  }

  /**
   * After open with a key: the object's page, its route read from the app (ui5DeepLink), in display mode; else
   * the app's list filtered by the key (ui5FilterList). The address opened is judged again first: only navigation
   * runs, never one that carries a function code or opens edit mode. `mayWrite`: the open was judged a write (a target
   * mapping that starts the app in edit mode): the answer does not say "display", nor that nothing was changed.
   */
  private async openObject(app: string, key: string | Record<string, string>, mayWrite = false): Promise<string> {
    const top = this.page.mainFrame();
    const link = await this.deepLink({ intent: app, key });
    const given = keyText(key);
    let why = "wait" in link ? "the app did not start within 20 s" : "why" in link ? link.why : "";
    if ("route" in link) {
      const r = await this.openRoute(app, link, mayWrite);
      if ("said" in r) return r.said;
      why = r.why;
    }
    // An app in a frame of its own (a transaction, Web Dynpro): no list here to filter.
    if ("framed" in link) return `open ${app}; key ${given} not used (${why}); ${await this.idle()}`;
    // No page to open: the list, filtered by the key.
    const values = "why" in link && link.values ? link.values : {};
    const search = typeof key === "string" ? key : undefined;
    let f: Awaited<ReturnType<typeof ui5FilterList>> = { wait: true };
    const by = Date.now() + this.keyWaitMs.filter;
    while ("wait" in f && Date.now() < by) {
      // The filter bar is filled and searched, within the action's wait: one that does not answer may still search
      // (TabFrozen says so).
      f = await this.give(top, () => top.evaluate(ui5FilterList, { values, ...(search ? { search } : {}) })).catch(unlessFrozen({ why: "the filter bar could not be filled" }));
      if ("wait" in f) await this.page.waitForTimeout(500);
    }
    if ("done" in f) return `open ${app}; no page for key ${given} (${why}): ${f.done}; ${await this.idle()}`;
    const fail = "why" in f ? f.why : "the app shows no filter bar";
    return `open ${app}; key ${given} not used (${why}; ${fail}): filter the list yourself; ${await this.idle()}`;
  }

  /** The object page route of a key in the app of `req.intent` (ui5DeepLink), once the app has started (at most keyWaitMs.start). */
  private async deepLink(req: { intent: string; key: string | Record<string, string>; set?: string }): Promise<DeepLink> {
    const top = this.page.mainFrame();
    const until = Date.now() + this.keyWaitMs.start;
    let link: DeepLink = { wait: true };
    while ("wait" in link && Date.now() < until) {
      link = await this.quick(() => top.evaluate(ui5DeepLink, req), 20_000, { why: "the app did not answer within 20 s" } as DeepLink);
      if ("wait" in link) await this.page.waitForTimeout(500);
    }
    return link;
  }

  /**
   * The object page route ui5DeepLink read (`link`), opened in the app of `app` when that address is judged
   * navigation: the answer, once the page shows that object; `why` when it was not opened. Throws when the page shows
   * something else (missedAnswer).
   */
  private async openRoute(app: string, link: { route: string; set: string; keys: string }, mayWrite: boolean): Promise<{ said: string } | { why: string }> {
    const top = this.page.mainFrame();
    const hash = `${app}&/${link.route}`;
    const judged = intentOf(hash) ? assessAction({ do: "open", app: hash }, undefined) : undefined;
    if (judged?.risk !== "navigate") return { why: `its address was not opened (${judged?.reason ?? "no intent"})` };
    // Within the action's wait: an open that does not answer may still run (TabFrozen says so).
    const r = await this.give(top, () => top.evaluate(ui5Open, hash)).catch(unlessFrozen("NOANSWER" as const));
    if (r !== "OK" && r !== "SAME") return { why: "the launchpad could not take the open" };
    // The page is idle before its object has come (OData V4 loads it after): waited for, up to 10 s.
    const by = Date.now() + 10_000;
    let note = await this.idle();
    while (Date.now() < by && !(await this.quick(() => top.evaluate(ui5ObjectShown, link.set), 3000, true))) await this.page.waitForTimeout(300);
    if (Date.now() < by) note = await this.idle();
    const said = `open ${app}, ${link.set} ${link.keys}${mayWrite ? "" : " (display)"}`;
    const built = addressObject(hash);
    const missed = built ? missedAnswer(said, await this.landed(), built, { mayWrite, byKey: false }) : undefined;
    if (missed) throw missed;
    return { said: `${said}; ${note}` };
  }

  /**
   * After an open of an object's address (`asked`): undefined when the page shows that object, or a page of another
   * kind (nothing is said of it); else throws what it shows instead (missedAnswer). An address of one object without
   * the draft keys its app needs (the PAGE line's, SAP-256: "The requested data was not found.") is opened again by
   * the object's route, read from the app with them: that open's answer.
   */
  private async openedAddress(asked: string, object: AddressObject, mayWrite: boolean): Promise<string | undefined> {
    const seen = await this.landed();
    let link: DeepLink | undefined;
    if ((seen.message !== undefined || seen.loading) && this.reopens(object, mayWrite)) {
      link = await this.deepLink({ intent: object.intent, key: object.key as string | Record<string, string>, set: object.set });
      if ("route" in link && /\bIsActiveEntity=/.test(link.route)) {
        const r = await this.openRoute(object.intent, link, mayWrite);
        if ("said" in r) return r.said;
        link = { why: r.why };
      }
    }
    const missed = missedAnswer(`open ${asked}`, seen, object, { mayWrite, ...(link ? { link } : {}) });
    if (missed) throw missed;
    return undefined;
  }

  /** The address names one object alone, with no draft key, and its open was judged navigation: its route may be read from the app and opened. */
  private reopens(object: AddressObject, mayWrite: boolean): boolean {
    return object.alone && !mayWrite && !!intentOf(object.intent);
  }

  /** What the page shows after an open of an object's address (ui5Landed), once its object page has its object (at most 10 s). */
  private async landed(): Promise<Landed> {
    const top = this.page.mainFrame();
    const by = Date.now() + 10_000;
    for (;;) {
      const seen = await this.quick(() => top.evaluate(ui5Landed), 3000, {} as Landed);
      if (!seen.loading || Date.now() >= by) return seen;
      await this.page.waitForTimeout(300);
    }
  }

  /**
   * Whether an open may write: judged a write when the guard asked (assessNow: edit mode, a function code, a target
   * mapping that starts the app writing), or its address says so. Read once, by the open it was judged for.
   */
  private openMayWrite(action: Action, asked: string): boolean {
    const app = typeof action.app === "string" ? action.app : undefined;
    const judged = app === undefined ? undefined : this.openJudged.get(app);
    if (app !== undefined) this.openJudged.delete(app);
    return judged === "commit" || assessAction({ do: "open", app: asked }, undefined).risk === "commit";
  }

  /** Back, the launchpad's way: its back button; without one, history, but never out of the launchpad. */
  private async back(): Promise<string> {
    const top = this.page.mainFrame();
    // ui5Back may open the home page itself: from here the page has the step. Asked within the action's wait: a page
    // that has not answered may have gone home, and history.back() then would be a second step.
    const r = await this.give(top, () => top.evaluate(ui5Back, TARGET_ATTR)).catch(unlessFrozen("HISTORY" as const));
    if (r === "BUTTON") {
      const target = top.locator(`[${TARGET_ATTR}]`).first();
      try {
        await this.give(top, () => target.click({ timeout: 5000 }));
        return "the launchpad's back button";
      } catch (e) {
        if (e instanceof TabFrozen) throw e;
        throw new ActionError("Back: the launchpad's back button is covered (a popup may be open); look at the screen again.");
      } finally {
        await this.ev(top)((attr: string) => document.querySelectorAll(`[${attr}]`).forEach((e) => e.removeAttribute(attr)), TARGET_ATTR).catch(() => {});
      }
    }
    if (r === "HOME") return "there is no page to go back to in this tab, so the launchpad's home page was opened";
    if (r === "ATHOME") return "this is the launchpad's home page, there is nothing to go back to";
    await this.give(top, () => top.evaluate(() => history.back()));
    return "browser history";
  }

  /**
   * The user's decimal and date notation as the launchpad hands it to UI5
   * from the user's SAP defaults (the "legacy" ABAP formats: number " ", X,
   * Y; date 1-6). Undefined when UI5 was not given them.
   */
  async notation(): Promise<{ sign?: "," | "."; spaced?: boolean; date?: string } | undefined> {
    const r = await this.quick(
      () => this.page.mainFrame().evaluate(() => {
        type Fmt = { getABAPNumberFormat?: () => unknown; getABAPDateFormat?: () => unknown; getLegacyNumberFormat?: () => unknown; getLegacyDateFormat?: () => unknown };
        const w = window as unknown as { sap?: { ui?: { require?: (n: string) => unknown; getCore?: () => { getConfiguration?: () => { getFormatSettings?: () => Fmt } } } } };
        let num: unknown;
        let date: unknown;
        try {
          const f = w.sap?.ui?.require?.("sap/base/i18n/Formatting") as Fmt | undefined;
          num = f?.getABAPNumberFormat?.();
          date = f?.getABAPDateFormat?.();
        } catch {
          /* an older UI5 */
        }
        try {
          const fs = w.sap?.ui?.getCore?.()?.getConfiguration?.()?.getFormatSettings?.();
          num ??= fs?.getLegacyNumberFormat?.();
          date ??= fs?.getLegacyDateFormat?.();
        } catch {
          /* no UI5 core */
        }
        return { num: typeof num === "string" ? num : null, date: typeof date === "string" ? date : null };
      }),
      3000,
      { num: null as string | null, date: null as string | null },
    );
    return notationOfCodes(r.num, r.date);
  }

  /** Where the time of the calls since `since` went, by phase (SAP_TIMINGS=on, or "timing":true). */
  timing(since?: number): string | undefined {
    return this.phases.text(since);
  }

  screenshot(): Promise<Buffer> {
    return maskedScreenshotTab(this.page, () => this.look({ compact: false, keep: true }));
  }

  /** An OData read from this tab, after the guard (act/odata.ts, browser/odata.ts). */
  odataGet(url: string, as: "json" | "text" | "xml", ms: number): Promise<ODataAnswer> {
    return odataGetInTab(this.page, url, as, ms);
  }

  /**
   * Where the value of control `id` comes from (SAP-245, fiori/binding.ts): read from UI5 in the frame that has it. A
   * frame of another origin than the tab's is not read: its service would be read at the tab's origin.
   */
  async odataBinding(id: string): Promise<ODataBinding | { why: string }> {
    const top = this.page.mainFrame();
    const origin = (u: string) => {
      try {
        return new URL(u).origin;
      } catch {
        return "";
      }
    };
    for (const f of (await this.framesNow()).ui5) {
      const r = await this.ev(f)(ui5Binding, id).catch(unlessFrozen(null));
      if (!r) continue;
      if (f !== top && origin(f.url()) !== origin(top.url())) return { why: "it is in a frame of another origin than the tab" };
      return r;
    }
    return { why: "not on the page" };
  }

  /**
   * What a person does in this tab (person.ts): listeners in its UI5 frames note each click, pick and value, and the
   * watch reads the screen after each. They send SAP nothing. A Web GUI or Web Dynpro app in the launchpad is not seen.
   */
  async watchPerson(busy: () => boolean, on: (step: ObservedStep) => void | Promise<void>): Promise<PersonWatcher> {
    let skipped = false;
    // Per frame, the document and the last note handed on: the page drops only those (a take that ran out of time loses none).
    const acks = new WeakMap<Frame, { doc: string; n: number }>();
    const none: PageNotes = { doc: "", events: [] };
    const ask = (f: Frame, o: Parameters<typeof ui5PersonEvents>[0], ms = 5000) => this.quick(() => f.evaluate(ui5PersonEvents, o), ms, none).catch(() => none);
    // Each frame is asked: the listeners go only where UI5 runs (ui5PersonEvents answers nothing elsewhere).
    const frames = async () => {
      const out: Frame[] = [];
      for (const f of this.liveFrames()) {
        if (f !== this.page.mainFrame() && (isWebguiUrl(f.url()) || isWebdynproUrl(f.url()))) {
          if (!skipped && (await frameShown(f).catch(() => false))) skipped = true;
        } else out.push(f);
      }
      return out;
    };
    // Actions of the server's running on the tab now (personAround).
    let serving = 0;
    // The frames are asked at once: one that does not answer holds the others up for its time-out only.
    const take = async (op: "take" | "drain" | "stop"): Promise<PageEvent[]> => {
      const all = await frames();
      const got = await Promise.all(
        all.map((f) => {
          const ack = acks.get(f);
          return ask(f, { op: op === "drain" ? "take" : op, ...(op === "drain" ? { commit: true as const } : {}), ...(ack ? { ack } : {}), ...(serving ? {} : { server: false as const }) });
        }),
      );
      const out: PageEvent[] = [];
      all.forEach((f, i) => {
        const g = got[i];
        if (!g?.doc) return;
        const was = acks.get(f);
        acks.set(f, { doc: g.doc, n: g.events.at(-1)?.n ?? (was?.doc === g.doc ? was.n : 0) });
        out.push(...g.events);
      });
      return out;
    };
    // The server's own input to the tab, while the watch runs: the page is told, and notes none of it.
    const mark = async (on: boolean) => {
      await Promise.all((await frames()).map((f) => ask(f, { op: "server", on }, 2000)));
    };
    let watch: FioriPersonWatch | undefined;
    this.personAround = async <T>(run: () => Promise<T>): Promise<T> => {
      // What the person did before this action is handed on first, on its own screens. Any such step: the action was
      // judged on the screen before it, and is not sent. (The wait for that step here let an Enter judged in a field
      // press the Delete of the dialog the person opened meanwhile.)
      if (await watch?.drain()) throw new NotRun("screen", PERSON_ACTED, await this.look({ compact: true }).catch(() => ""));
      serving++;
      try {
        await mark(true);
        return await run();
      } finally {
        await mark(false).catch(() => {});
        serving--;
        watch?.served();
      }
    };
    watch = new FioriPersonWatch(
      {
        take,
        end: () => {
          this.personAround = undefined;
        },
        look: () => this.look({ compact: false }),
        settle: () => this.idle().then(() => undefined),
        rate: (action, facts, language) => assessAction(action, facts, language ? { language } : {}),
        framesSkipped: () => skipped,
      },
      busy,
      on,
    );
    try {
      await watch.start();
    } catch (e) {
      this.personAround = undefined;
      throw e;
    }
    return watch;
  }

  /** Nothing to release: the tab and the browser are the user's. */
  async close(): Promise<void> {}
}
