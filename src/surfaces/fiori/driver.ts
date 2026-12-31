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
 *
 * In layers, each a class the next one extends: the tab, its frames and the wait (page-access.ts), reading it
 * (reader.ts), opening apps (opener.ts), and here what an action is judged by, and done.
 */
import type { Dialog, Frame } from "playwright-core";
import { isWebdynproUrl, isWebguiUrl } from "../browser/classify.js";
import { odataGetInTab } from "../browser/odata.js";
import { windowCheck, windowNote } from "../browser/window.js";
import { ONE_LINE_NOTE, oneLine, type WdaAddress, wdaOfAddress, writtenTransactionOf, writtenWdaNameOf } from "../../guard/action.js";
import { withEditing } from "../../guard/assess-helpers.js";
import { type Action, ActionError, AppsListed, NotRun, type AssessOptions, type Assessment, type Driver, type ODataAnswer, type ODataBinding, type ObservedStep, type PersonWatcher } from "../../core/types.js";
import { wantsOn } from "../../core/tick.js";
import { webguiActInFrame, webguiAssessInFrame, webguiSessionOf } from "../webgui/index.js";
import { actionLabel, inputReached, notFrozen, reachedLateText, SentAnswer, TabFrozen, tabAnswers, takenLateText, unlessFrozen } from "../browser/frozen.js";
import { LOGON_REFUSAL } from "../../guard/words.js";
import { webdynproActInFrame, webdynproAssessInFrame, webdynproHas } from "../webdynpro/index.js";
import { appOf, assessAction, assessColumns, draftChange, fioriTreeHow, intentOf, type KeyContext, makesDraft, popupInTheWay, QUICK_VIEW_RULE, SAVES_SETTINGS_RULE, SMART_LINK_RULE, severalControls, targetWrites } from "./risk.js";
import { ui5Binding } from "./binding.js";
import { FioriPersonWatch, type PageEvent, type PageNotes, ui5PersonEvents } from "./person.js";
import { keyOf } from "../../core/web-keys.js";
import { type BoundDraft, ui5Draft, ui5EditState, ui5HoldDirect, ui5Editing } from "./page/draft.js";
import { type ColumnSettings, type ControlFacts, type ControlRequest, type ControlResult, TARGET_ATTR } from "./page/types.js";
import { companionTour, ui5CloseScanner, ui5InTopPopup, ui5PopupOpen } from "./page/popups.js";
import { ui5Back, ui5Logon } from "./page/shell.js";
import { ui5Control, ui5SectionPlace } from "./page/control.js";
import { sapRequests } from "./requests.js";
import { targetApp } from "./session.js";
import { frameShown, focusIn } from "./frames.js";
import { withoutKey, CONFIG_HELP, closest, appsText, OPEN_HELP, NOT_LISTED, fioriIntentOfOkcode, HOME_INTENT, WDA_INPUT, notationOfCodes, route } from "./open.js";
import { type OnScreenDraft, draftParts, leftDraftNote } from "./drafts.js";
import { ui5Apps, type LaunchpadApp } from "./page/apps.js";
import { columnsAsked, columnsRefusal, SETTINGS_DIALOG_MS, SETTINGS_POLL_MS, pickColumns, MAX_COLUMNS } from "./columns.js";
import { ui5RowOf, type RowOf } from "./page/rows.js";
import { tabsOpenedBy, newTabsNote } from "./tabs.js";
import { FioriOpener } from "./opener.js";
import { SETTLE_FIXED_MS } from "./page-access.js";
/** Actions only SAP GUI screens have: they go to the Web GUI frame. */
const WEBGUI_ONLY = new Set(["okcode", "tree", "grid", "toolbar"]);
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

/** Said when the server's own window was restored but the action is not tried again (or failed again). */
export const RESTORED_LOOK = "The browser window was minimised; it is shown again now, but the action did not go through. Look at the screen (sap_look), then act again.";

/** A click did not go through in the server's own window, which was minimised and is restored now: the act tries once more. */
export class WindowRestored extends Error {
  constructor() {
    super("The browser window was minimised; it is restored now.");
  }
}

export class FioriDriver extends FioriOpener implements Driver {
  /** The last act went to a Web GUI frame and sent SAP nothing (`stayedInPage`). */
  private inPage = false;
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
   * whole id, which act is given (guard/guard.ts asJudged); kept until that press, whatever else is judged before it.
   */
  private holdDirect = new Map<string, boolean>();
  /**
   * Where each table kept its settings when a select of its columns was judged (assessHere), by the table's whole id:
   * the act presses the OK of a table that saves its settings at once only when the guard was told so (showColumns).
   */
  private columnsJudged = new Map<string, ColumnSettings["keeps"]>();
  /** While a person recording watches the tab: runs an action of the server's, the page told it is the server's (person.ts). */
  private personAround: (<T>(run: () => Promise<T>) => Promise<T>) | undefined;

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
    // A handle (a tail of the id) is acted on by the whole id of the control judged (guard/guard.ts asJudged), a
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

  /** An open of a Web Dynpro application (its address, or its name), judged as the Shell-startWDA intent that opens it. */
  private async assessWda(action: Action, named: WdaAddress | { why: string }, options: AssessOptions): Promise<Assessment> {
    const wda = await this.startWda(action, named);
    if (!wda) throw new ActionError(OPEN_HELP);
    const { config: _c, ...plain } = action;
    const { resolved: _r, named: _n, ...judged } = await this.assessHere({ ...plain, app: wda }, options);
    return { ...judged, app: wda };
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

  /** Closes SAPUI5's barcode scanner dialog when that runs no app code (ui5CloseScanner); what the answer says of it. */
  private async closeScanner(): Promise<string> {
    const { ui5 } = await this.frames();
    for (const f of ui5) {
      if ((await this.quick(() => f.evaluate(ui5CloseScanner).catch(() => "NONE" as const), 3000, "NONE" as const)) !== "CLOSED") continue;
      return `; a "Scan a Barcode" dialog was open: closed, nothing scanned; ${await this.idle()}`;
    }
    return "";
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

  /** An OData read from this tab, after the guard (act/odata.ts, surfaces/browser/odata.ts). */
  odataGet(url: string, as: "json" | "text" | "xml", ms: number): Promise<ODataAnswer> {
    return odataGetInTab(this.page, url, as, ms);
  }

  /**
   * Where the value of control `id` comes from (SAP-245, surfaces/fiori/binding.ts): read from UI5 in the frame that has it. A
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
