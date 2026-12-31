/**
 * The Web Dynpro driver: one Web Dynpro ABAP frame, the main frame of its own
 * tab or a frame the Fiori driver hands in (a Web Dynpro app inside the
 * launchpad).
 *
 * The view reads the screen's controls (page.ts, view.ts); actions find
 * their control by its id in the view and run as a person's clicks and keys
 * (act.ts), then wait for Web Dynpro's round trip (idle.ts). The judge
 * (assess.ts, risk.ts) rates each action on the screen read just before; it
 * resolves the action's id to the control's whole stable id (`resolved`), so
 * the action runs on the control judged.
 */
import type { Frame, Page } from "playwright-core";
import { stillOwned } from "../browser/chrome.js";
import { isWebdynproUrl, tabWhere } from "../browser/classify.js";
import { within } from "../browser/tab.js";
import { maskedScreenshotTab } from "../browser/mask.js";
import { ROW_CAP } from "../../core/reads.js";
import { type Action, ActionError, type Assessment, type Driver, type LookOptions, type SessionInfo } from "../../core/types.js";
import { LOGON_REFUSAL } from "../../guard/words.js";
import { sessionCookies } from "../webgui/screen.js";
import { errorPageRefusal, wdaActing, wdaActOn, wdaKey, wdaScrollTo } from "./act.js";
import { frozenAt, tabAnswers, unlessFrozen } from "../browser/frozen.js";
import { loadingShown, wdaAnswer, wdaIdle, wdaInFlight, wdaMark } from "./idle.js";
import { wdaAppUrl, wdaOfAddress } from "../../guard/action.js";
import { assessWda } from "./assess.js";
import { extractWdaFacts, type WdaFacts } from "./facts.js";
import { extractWda, wdaErrorPage, type WdaControl, type WdaPage, type WdaRow } from "./page.js";
import { wdaControlView, wdaFind, wdaView } from "./view.js";

type Env = Record<string, string | undefined>;

/** A tab Chrome has frozen or discarded never answers: discovery must not wait for it. */
const FACTS_TIMEOUT_MS = 3000;

/** A screen of Web Dynpro reads in some 15 ms (a freight order); a page that does not answer in this time is not read. */
const READ_TIMEOUT_MS = 10_000;

/** What the frame says about itself and its screen, in one round trip; undefined parts when it does not answer in time. */
export async function wdaRead(frame: Frame): Promise<{ facts?: WdaFacts; page?: WdaPage; loading?: boolean }> {
  const expr = `(() => { const facts = (${extractWdaFacts})(); let page; try { page = facts.logon ? undefined : (${extractWda})({ rows: ${Number(ROW_CAP)} }); } catch (e) { page = undefined; } try { const error = page && (${wdaErrorPage})(); if (typeof error === "string") page.error = error; } catch (e) {} let loading = false; try { loading = (${loadingShown})(); } catch (e) {} return { facts, page, loading }; })()`;
  return within(
    Promise.resolve().then(() => frame.evaluate(expr) as Promise<{ facts?: WdaFacts; page?: WdaPage; loading?: boolean }>),
    READ_TIMEOUT_MS,
    {},
  ).catch(() => ({}));
}

/** What the frame says about itself; undefined when it does not answer in time. */
export function wdaFacts(frame: Frame): Promise<WdaFacts | undefined> {
  return within<WdaFacts | undefined>(
    Promise.resolve().then(() => frame.evaluate(extractWdaFacts)),
    FACTS_TIMEOUT_MS,
    undefined,
  );
}

/**
 * Runs in the page: the DOM ids of the focused element and the elements around it, the innermost first; and whether
 * the focused element is a button, a link or a menu entry (Enter and Space press it).
 */
export function focusChain(): { ids: string[]; press: boolean } {
  const ids: string[] = [];
  const a = document.activeElement;
  for (let e: Element | null = a; e && ids.length < 40; e = e.parentElement) if (e.id) ids.push(e.id);
  const press = !!a && a.matches("a, button, [role=button], [role=link], [role^=menuitem], [ct=B], [ct=LN], [ct=LNC]");
  return { ids, press };
}

/**
 * The system and client a frame runs on. The client is the address's sap-client; the system is the one the page names
 * (WdaFacts.system), else the one session cookie that fits (surfaces/webgui/screen.ts cookieIdentity). Every doubt leaves the
 * system unknown, never another: the host's cookies name logons, and none of them of the page's system and the
 * address's client means the address or the page is not this tab's logon (GitHub #183). Without an address client the
 * client comes from a cookie only when it is the host's one logon.
 */
export function identityOf(f: Pick<WdaFacts, "client" | "system"> | undefined, cookies: { system: string; client: string }[]): { system?: string; client?: string } {
  const client = f?.client || "";
  const system = f?.system || "";
  const only = cookies.length === 1 ? cookies[0] : undefined;
  if (client) {
    const fits = cookies.filter((c) => c.client === client && (!system || c.system === system));
    if (system) return !cookies.length || fits.length ? { system, client } : { client };
    return fits.length === 1 && fits[0] ? { system: fits[0].system, client } : { client };
  }
  if (system) {
    if (cookies.length && !cookies.some((c) => c.system === system)) return {};
    return only ? { system, client: only.client } : { system };
  }
  return only ? { ...only } : {};
}

async function systemOf(frame: Frame, f: WdaFacts | undefined): Promise<{ system?: string; client?: string }> {
  const cookies = await Promise.resolve()
    .then(() => sessionCookies(frame.page(), frame.url()))
    .catch(() => [] as { system: string; client: string }[]);
  return identityOf(f, cookies);
}

/** The screen of a frame just read, or an ActionError that says why there is none. */
async function readPage(frame: Frame): Promise<WdaPage> {
  const { facts: f, page } = await wdaRead(frame);
  if (f?.logon) throw new ActionError(LOGON_REFUSAL);
  if (!page) throw new ActionError("The Web Dynpro screen could not be read (still loading?). Look again in a moment.");
  return page;
}

/**
 * The screen of a Web Dynpro frame as text (compact by default); null if the frame is not Web Dynpro. With
 * `options.id`, that control alone, with all its rows and entries; with `rows` too, those rows, scrolled to.
 */
export async function webdynproLookInFrame(frame: Frame, options: Partial<LookOptions> = {}): Promise<string | null> {
  const { facts: f, page, loading } = await wdaRead(frame);
  if (!f || (!f.wda && !f.logon && !isWebdynproUrl(frame.url()))) return null;
  if (f.logon && options.id) throw new ActionError(LOGON_REFUSAL);
  if (options.id) {
    if (!page) throw new ActionError("The Web Dynpro screen could not be read (still loading?). Look again in a moment.");
    if (options.rows) return lookRows(frame, page, options.id, options.rows);
    return wdaControlView(page, options.id);
  }
  const id = await systemOf(frame, f);
  // While Web Dynpro works on a step the screen is from before it: the view says so, and the guard waits or refuses.
  const busy = !f.logon && (!!loading || wdaInFlight(frame));
  return wdaView(f, page, { compact: options.compact ?? true, system: id.system ? `${id.system}${id.client ? ` (${id.client})` : ""}` : "", busy });
}

/** The most scrolls one read of rows makes. */
const ROW_PAGES = 60;

/**
 * Rows `from` to `to` of a table or tree: those the page holds, and for the others the table is scrolled to them
 * (Web Dynpro holds only some rows in the page and fetches the others as the table scrolls).
 */
async function lookRows(frame: Frame, page: WdaPage, ident: string, rows: { from: number; to: number }): Promise<string> {
  let t = wdaFind(page, ident);
  if (!t.c.table) return wdaControlView(page, ident, rows);
  const got = new Map<number, WdaRow>();
  const take = (c: WdaControl) => {
    for (const r of c.table?.rows ?? []) if (r.index >= rows.from && r.index <= rows.to) got.set(r.index, r);
  };
  take(t.c);
  const end = Math.min(rows.to, t.c.table.total - 1);
  let scrolled = "";
  for (let n = 0; n < ROW_PAGES; n++) {
    let missing: number | undefined;
    for (let i = rows.from; i <= end; i++)
      if (!got.has(i)) {
        missing = i;
        break;
      }
    if (missing === undefined) break;
    const before = [...got.keys()].length;
    scrolled = await wdaScrollTo(frame, t, missing);
    t = wdaFind(await readPage(frame), t.c.sid || t.id);
    take(t.c);
    if (got.size === before) break;
  }
  const table = t.c.table ?? { cols: [], rows: [], total: 0, first: 0, visible: 0, tree: false };
  const all: WdaControl = { ...t.c, table: { ...table, rows: [...got.values()].sort((a, b) => a.index - b.index) } };
  const view = wdaControlView({ windows: [{ name: "main", title: "", controls: [all] }], ms: 0 }, all.sid || t.id, rows);
  return scrolled ? `${view}\n  (${scrolled.replace(/^scroll \S+: /, "the table is scrolled now: ")})` : view;
}

/** The application a Web Dynpro frame runs ("/SCMTMS/FRE_ORDER"); undefined when it does not say. */
export async function webdynproAppInFrame(frame: Frame): Promise<string | undefined> {
  return (await wdaFacts(frame))?.app || undefined;
}

/** The system and client a Web Dynpro frame runs on, by SAP's cookie and its address; undefined when it names no system. */
export async function webdynproSystemInFrame(frame: Frame): Promise<{ system: string; client?: string } | undefined> {
  const f = await wdaFacts(frame);
  if (!f || f.logon) return undefined;
  const id = await systemOf(frame, f);
  return id.system ? { system: id.system, ...(id.client ? { client: id.client } : {}) } : undefined;
}

/** Does a popup window show on this frame's screen? True when the frame does not read: not known is taken as one. */
export async function webdynproPopupInFrame(frame: Frame): Promise<boolean> {
  const { page } = await wdaRead(frame).catch(() => ({ page: undefined }));
  return !page || page.windows.some((w) => w.name !== "main");
}

/** Does the id name a control of this frame's screen (one or several)? False when the frame does not read. */
export async function webdynproHas(frame: Frame, id: string): Promise<boolean> {
  const { page } = await wdaRead(frame);
  if (!page) return false;
  try {
    wdaFind(page, id);
    return true;
  } catch (e) {
    return /names \d+ controls/.test((e as Error).message);
  }
}

/** What the judge read under a place id ("popup1/btn[0]"): a control without a stable id is found again by its place only. */
export interface JudgedPlace {
  kind: string;
  label: string;
  window: string;
}
/** The place ids judged last on each frame, with what they named: the act checks it acts on that control. */
const judgedPlaces = new WeakMap<Frame, Map<string, JudgedPlace>>();

/** Why the control a place id names now is not the one judged under it; undefined when it is. Pure. */
export function placeChanged(judged: JudgedPlace, now: JudgedPlace): string | undefined {
  if (judged.kind === now.kind && judged.label === now.label && judged.window === now.window) return undefined;
  return `it was ${judged.kind} "${judged.label}" when judged and is ${now.kind} "${now.label}" now`;
}

/** Remembers what a place id named when judged (a control with a stable id is found by it, and needs nothing). */
function rememberPlace(frame: Frame, page: WdaPage | undefined, action: Action): void {
  const known = judgedPlaces.get(frame) ?? new Map<string, JudgedPlace>();
  judgedPlaces.set(frame, known);
  if (!page || typeof action.id !== "string") return;
  try {
    const { c, id, window } = wdaFind(page, action.id);
    if (c.sid) known.delete(id);
    else known.set(id.toLowerCase(), { kind: c.kind, label: c.label, window });
  } catch {
    // The judge said why already.
  }
}

/**
 * Classifies an action on a Web Dynpro frame: read, navigate or commit. Refuses on a logon page. An action on a
 * control finds it first (an ActionError when the id names none or several) and gives its whole stable id, or its
 * place id, as `resolved`: the server acts with that id, on the control judged.
 */
export async function webdynproAssessInFrame(frame: Frame, action: Action, options: { unreadFloor?: boolean } = {}): Promise<Assessment> {
  const { facts: f, page } = await wdaRead(frame);
  if (f?.logon) throw new ActionError(LOGON_REFUSAL);
  const ctx = { language: f?.language, app: f?.app, title: f?.title, ...(options.unreadFloor ? { unreadFloor: true } : {}) };
  if (action.do === "key") {
    const f = await within<{ ids?: unknown; press?: unknown } | undefined>(
      Promise.resolve().then(() => frame.evaluate(focusChain)),
      FACTS_TIMEOUT_MS,
      undefined,
    ).catch(() => undefined);
    const focus = Array.isArray(f?.ids) ? f.ids.filter((x): x is string => typeof x === "string") : [];
    return assessWda(action, page, { ...ctx, focus, focusPress: f?.press === false ? false : undefined });
  }
  if (action.id && !page) throw new ActionError("The Web Dynpro screen could not be read (still loading?). Look again in a moment.");
  const a = assessWda(action, page, ctx);
  rememberPlace(frame, page, action);
  return a;
}

/** How long an app opened in the tab may take to show its first screen. */
const OPEN_MS = 60_000;

export { wdaAppUrl } from "../../guard/action.js";

/** Opens an application in the tab, on the host it is on, and waits until its first screen reads. */
async function wdaOpen(page: Page, action: Action, client: string | undefined): Promise<string> {
  const f = await wdaFacts(page.mainFrame());
  const sent = String(action.app ?? "").trim();
  // The app's address: the application it names, on this tab's host and client (assess.ts assessOpen).
  const address = wdaOfAddress(sent);
  if (address && "why" in address) throw new ActionError(`open ${sent.slice(0, 120)}: ${address.why}. Nothing was opened.`);
  const here = new URL(page.url()).origin;
  if (address?.origin && address.origin.toLowerCase() !== here.toLowerCase()) throw new ActionError(`open ${sent.slice(0, 120)}: that address is on ${address.origin}, and this tab on ${here}; nothing was opened.`);
  const tabClient = f?.client || client;
  if (address?.client && tabClient && address.client !== tabClient) throw new ActionError(`open ${sent.slice(0, 120)}: that address is for client ${address.client}, and this tab is logged on to client ${tabClient}; nothing was opened.`);
  const app = (address?.app ?? sent).toUpperCase();
  const config = typeof action.config === "string" ? action.config : address?.config;
  const url = wdaAppUrl(page.url(), app, { client: tabClient, language: f?.language, ...(config ? { config } : {}) });
  const frame = page.mainFrame();
  const mark = wdaMark(frame);
  await page.goto(url, { waitUntil: "load", timeout: OPEN_MS });
  // The page comes as a frame of the app, which fetches its first screen in round trips of its own: done when the
  // tab is quiet and a control reads.
  const until = Date.now() + OPEN_MS;
  for (;;) {
    const idle = await wdaIdle(frame, mark, Math.max(1000, until - Date.now()));
    const { facts, page: screen } = await wdaRead(frame);
    if (facts?.logon) return `opened ${app}: SAP asks for a logon (${LOGON_REFUSAL})`;
    if (facts?.wda && screen?.windows.some((w) => w.controls.length)) return `opened ${facts.app || app}${facts.title ? ` "${facts.title}"` : ""}`;
    if (idle !== "idle" || Date.now() > until) return `opened ${url}; its first screen has not come yet: look again in a moment`;
    await new Promise((r) => setTimeout(r, 250));
  }
}

/**
 * Runs an action on a Web Dynpro frame: a key to the focused element, or an action on the control its id names. On a
 * tab that stops answering, the answer says what was sent (wdaActing, SAP-235).
 */
export function webdynproActInFrame(frame: Frame, action: Action): Promise<string> {
  return wdaActing(frame, action, () => actInFrame(frame, action));
}

async function actInFrame(frame: Frame, action: Action): Promise<string> {
  if (action.do === "key") {
    if ((await wdaFacts(frame))?.logon) throw new ActionError(LOGON_REFUSAL);
    // A key goes past the error page to the app behind it (focus is not covered): refused as a click is (SAP-157).
    const error = await wdaAnswer(frame, () => frame.evaluate(wdaErrorPage)).catch(unlessFrozen(null));
    if (error !== null) throw new ActionError(errorPageRefusal(error));
    return wdaKey(frame, action);
  }
  if (action.do === "open") throw new ActionError("In a launchpad, open apps with the launchpad's intents; open works on a Web Dynpro tab of its own.");
  if (["okcode", "grid", "toolbar", "focus"].includes(action.do))
    throw new ActionError(`"${action.do}" does not work in a Web Dynpro app. Use press, set, select, check, combo, f4, tree, scroll or key, with ids from sap_look.`);
  if (!action.id) throw new ActionError(`"${action.do}" needs the id of a control from sap_look.`);
  const page = await readPage(frame);
  // A place id names whatever is at that place now: the act runs only if that is still the control judged.
  const judged = judgedPlaces.get(frame)?.get(String(action.id).trim().toLowerCase());
  if (judged) {
    const { c, id, window } = wdaFind(page, String(action.id));
    const changed = placeChanged(judged, { kind: c.kind, label: c.label, window });
    if (changed) throw new ActionError(`${id}: the screen changed under it (${changed}), so nothing was done. Look again.`);
  }
  return wdaActOn(frame, page, action);
}

/** The session line of a Web Dynpro tab. */
export async function describeWda(page: Page, id: string, f: WdaFacts | undefined): Promise<SessionInfo> {
  const url = new URL(page.url());
  const who = f?.logon ? {} : await systemOf(page.mainFrame(), f);
  const client = who.client || f?.client || undefined;
  // A tab whose page does not answer gives no title either (SAP-235).
  const title = f?.title || (await within(page.title(), FACTS_TIMEOUT_MS, ""));
  return {
    id,
    surface: "webdynpro",
    ...(f?.logon ? { logon: true } : {}),
    ...(who.system ? { system: who.system } : {}),
    ...(client ? { client } : {}),
    ...(f?.app ? { transaction: f.app } : {}),
    ...(title ? { title } : {}),
    where: tabWhere(title, page.url()),
    url: `${url.origin}${url.pathname}`,
  };
}

export class WebDynproDriver implements Driver {
  constructor(
    public info: SessionInfo,
    private readonly page: Page,
    private readonly env: Env,
  ) {}

  /**
   * The tab is open, its browser connected, and it is still a Web Dynpro tab. A tab known not to answer stays this
   * session's: its page cannot have moved, and look and act say it does not answer (SAP-235).
   */
  async valid(): Promise<boolean> {
    if (!this.page.isClosed() && frozenAt(this.page) !== undefined) return true;
    return stillOwned(this.page, "webdynpro", this.env);
  }

  private get frame(): Frame {
    if (this.page.isClosed()) throw new Error(`${this.info.where} was closed. Call sap_sessions to list the open sessions.`);
    return this.page.mainFrame();
  }

  async refresh(): Promise<SessionInfo> {
    // A tab known not to answer is asked once, briefly; while it does not, its last facts stand (look and act say so).
    if (frozenAt(this.page) !== undefined && (await tabAnswers(this.page, this.frame).then(() => false, () => true))) return this.info;
    const f = await wdaFacts(this.frame);
    if (!isWebdynproUrl(this.page.url()) && !f?.wda) throw new Error(`${this.info.where} is no longer a Web Dynpro session. Call sap_sessions to list the open sessions.`);
    this.info = await describeWda(this.page, this.info.id, f);
    return this.info;
  }

  async look(options: LookOptions): Promise<string> {
    // A tab known not to answer is asked once, briefly: said at once while it still does not (SAP-235).
    await tabAnswers(this.page, this.frame);
    const r = await webdynproLookInFrame(this.frame, options);
    if (r === null) throw new ActionError(`${this.info.where} does not answer as a Web Dynpro page (still loading?). Look again in a moment, or call sap_sessions.`);
    return r;
  }

  async assess(action: Action): Promise<Assessment> {
    await tabAnswers(this.page, this.frame);
    return webdynproAssessInFrame(this.frame, action);
  }

  act(action: Action): Promise<string> {
    // Opening an application is this tab's: in a launchpad frame, the launchpad opens apps.
    if (action.do === "open") return wdaOpen(this.page, action, this.info.client);
    return webdynproActInFrame(this.frame, action);
  }

  screenshot(): Promise<Buffer> {
    return maskedScreenshotTab(this.page, () => this.look({ compact: false, keep: true }));
  }

  /** Nothing to release: the tab is the user's, and the Chrome connection is shared with the other surfaces. */
  async close(): Promise<void> {}
}
