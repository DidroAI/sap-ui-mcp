/**
 * The Web GUI surface: SAP GUI for HTML tabs in the user's Chrome.
 *
 * Which tabs are Web GUI is decided in one place, surfaces/browser/classify.ts: the
 * URL path contains /sap/bc/gui/sap/its/webgui, or the main frame holds Web
 * GUI's controls (`lsdata`) with its system information items or command
 * field. Web GUI inside a Fiori launchpad (an iframe) belongs to the Fiori
 * surface, which reads and drives it with the three `...InFrame` functions.
 */
import type { Frame, Page, Request } from "playwright-core";
import { chromeAttached, chromeDoctor, chromeTabs, extensionMode, targetOf, type ChromeTab, noSessionHint, sapTabs, stillOwned } from "../browser/chrome.js";
import { isWebguiUrl, tabWhere, WEBGUI_PATH } from "../browser/classify.js";
import { odataGetInTab } from "../browser/odata.js";
import { within } from "../browser/tab.js";
import { maskedScreenshotTab } from "../browser/mask.js";
import { compact } from "../../view/compact.js";
import { type Action, ActionError, type Assessment, type DiscoverOptions, type Driver, type LookOptions, type ObservedStep, type ODataAnswer, type PersonWatcher, type SessionInfo, type Surface } from "../../core/types.js";
import { assessAction } from "./assess.js";
import { PersonWatch } from "./observe.js";
import { evalLs } from "./controls.js";
import { assess, look, view } from "./reader.js";
import { runningSince, sentBeforeEnd } from "./running.js";
import { cookieIdentity, lookRead, pageShows } from "./screen.js";
import { endedText, fromWebGui, frozenAt, SessionEnded, tabAnswers, WebGuiSession } from "./session.js";
import { transactionOf, wdaAppUrl, wdaOfAddress, wdaPath, writtenWdaNameOf } from "../../guard/action.js";
import { extractFacts, focusedControl, type PageFacts } from "./page/control.js";
import { act } from "./act.js";

type Env = Record<string, string | undefined>;

const sessions = new WeakMap<Frame, WebGuiSession>();
export function webguiSessionOf(frame: Frame): WebGuiSession {
  let s = sessions.get(frame);
  if (!s) {
    s = new WebGuiSession(frame);
    sessions.set(frame, s);
  }
  return s;
}
const sessionOf = webguiSessionOf;

/** A tab Chrome has frozen or discarded never answers: discovery must not wait for it. */
const FACTS_TIMEOUT_MS = 3000;

function facts(frame: Frame): Promise<PageFacts | undefined> {
  return within<PageFacts | undefined>(frame.evaluate(extractFacts), FACTS_TIMEOUT_MS, undefined);
}

async function isWebGui(frame: Frame): Promise<boolean> {
  return (await facts(frame))?.webgui === true;
}

/** The transaction a Web GUI frame shows ("SE38", "VA03 (start)"); undefined when the frame is not Web GUI or does not say. */
export async function webguiTransactionInFrame(frame: Frame): Promise<string | undefined> {
  const f = await facts(frame);
  return (f?.webgui && f.transaction) || undefined;
}

/** The system and client a Web GUI frame names (its system information, else SAP's cookie); undefined when it names none. */
export async function webguiSystemInFrame(frame: Frame): Promise<{ system: string; client?: string } | undefined> {
  const f = await facts(frame);
  if (!f?.webgui || f.logon) return undefined;
  const cookie = f.system ? {} : await cookieIdentity(frame.page(), frame.url()).catch(() => ({}) as { system?: string; client?: string });
  const system = f.system || cookie.system;
  const client = f.client || cookie.client;
  return system ? { system, ...(client ? { client } : {}) } : undefined;
}

/** The screen of a Web GUI frame as text, compact or full; null if the frame is not Web GUI. */
export async function webguiLookInFrame(frame: Frame, compactView: boolean): Promise<string | null> {
  if (!(await isWebGui(frame))) return null;
  const session = sessionOf(frame);
  const full = await look(session);
  return compactView ? compact(full, { identity: session.identity, shown: session.shown }) : full;
}

/** Runs one action in a Web GUI frame and waits for the new screen. Returns a one-line note. */
export async function webguiActInFrame(frame: Frame, action: Action): Promise<string> {
  return act(sessionOf(frame), action);
}

/** Classifies an action on a Web GUI frame from its current screen: read, navigate or commit. */
export async function webguiAssessInFrame(frame: Frame, action: Action): Promise<Assessment> {
  // reader.ts reads the view, the menus, the logon language and the focused control; it refuses on a logon screen.
  return assess(sessionOf(frame), action);
}

/** The id of the control with the keyboard focus in this frame, as the full view writes it; undefined: none, or one of Web GUI's own. */
export async function webguiFocusInFrame(frame: Frame): Promise<string | undefined> {
  const f = await evalLs(sessionOf(frame), focusedControl, undefined).catch(() => null);
  return f?.sid || undefined;
}

/**
 * The system and client of a Web GUI tab: what its page shows, else SAP's session cookie, else the address's
 * sap-client. A cookie of another system's logon (the host's other tab) gives no client to a page that names its system.
 */
export function pageIdentity(f: Partial<Pick<PageFacts, "system" | "client">> | undefined, cookie: { system?: string; client?: string }, url: URL): { system?: string; client?: string } {
  const system = f?.system || cookie.system;
  const sameLogon = !f?.system || !cookie.system || cookie.system.toUpperCase() === f.system.toUpperCase();
  const client = f?.client || (sameLogon ? cookie.client : undefined) || url.searchParams.get("sap-client") || undefined;
  return { ...(system ? { system } : {}), ...(client ? { client } : {}) };
}

async function describe(page: Page, id: string, f: PageFacts | undefined): Promise<SessionInfo> {
  const url = new URL(page.url());
  // A logon page belongs to no session yet: a cookie names another tab's (sap_sessions called an ECC logon tab
  // "S4H (300)", live 2026-11-23).
  const cookie = (f?.system && f.client) || f?.logon ? {} : await cookieIdentity(page, page.url());
  const { system, client } = pageIdentity(f, cookie, url);
  // A tab whose page does not answer gives no title either (SAP-235).
  const title = f?.title || (await within(page.title(), FACTS_TIMEOUT_MS, ""));
  return {
    id,
    surface: "webgui",
    ...(f?.logon ? { logon: true } : {}),
    ...(system ? { system } : {}),
    ...(client ? { client } : {}),
    ...(f?.user ? { user: f.user } : {}),
    ...(f?.transaction ? { transaction: f.transaction } : {}),
    ...(title ? { title } : {}),
    where: tabWhere(title, page.url()),
    url: `${url.origin}${url.pathname}`,
  };
}

const isWebGuiTab = (url: string, f: PageFacts | undefined) => isWebguiUrl(url) || f?.webgui === true;

/** The Web GUI tabs among the open tabs (the classifier's answer), with their session facts. */
async function discover(env: Env, options: DiscoverOptions = {}): Promise<{ tab: ChromeTab; info: SessionInfo }[]> {
  const mine = (await sapTabs(env, options)).filter((t) => t.owner === "webgui");
  return Promise.all(mine.map(async ({ tab }) => {
    const info = await describe(tab.page, `chrome:${tab.id}`, await facts(tab.page.mainFrame()));
    if (tab.openerId) info.openerSession = `chrome:${tab.openerId}`;
    return { tab, info };
  }));
}

/** The last line of a view read while Web GUI is still busy with a step. */
export const STILL_WORKING =
  "NOTE SAP is still working on a step (Web GUI has locked the page until its answer is drawn): this screen is from before that step and will change. Look again in a moment, and act when the step has ended.";

/**
 * The NOTE of a view read while Web GUI keeps its page locked and no SAP screen is on it: blank, or `shows`, what the
 * page says instead. While a step runs, Web GUI leaves the screen before it on the page; in 14 benchmark runs where the
 * screen was gone (S/4HANA, mostly after net::ERR_NETWORK_CHANGED) it never came back (SAP-246). It stays a NOTE that
 * SAP is still working (view/screen.ts stillWorking): nothing is judged or done on such a page, as before.
 */
export function noScreenNote(shows: string): string {
  return `NOTE SAP is still working on a step, Web GUI says (it has locked the page), but no SAP screen is on the page${shows ? `, only: "${shows.replace(/"/g, "'")}"` : ": it is blank"}. While a step runs, the screen before it stays on the page, so this one may not come back.`;
}
const NO_SCREEN_NEXT = "Look once more in a minute; if there is still no screen, ask the user to reload the tab (input not saved in it is lost).";
/** A view with a screen on it: a window, or the page's own message that the connection dropped (which says what to do). */
const HAS_SCREEN = /^(?:WINDOW |NOTE Web GUI shows )/m;

/** Before an action is judged: refused when the SAP session in the tab has ended (with the step sent before, if any). */
export async function refuseIfEnded(session: WebGuiSession): Promise<void> {
  const gone = await session.ended();
  if (gone) throw new SessionEnded(gone, session);
}

/** The view of a tab whose SAP session has ended; `sent`: the step sent before, when one is known (running.ts). */
export function endedView(said: string, sent = ""): string {
  return ["TRANSACTION   PROGRAM   SCREEN ", `WINDOW wnd[0]  "${said.slice(0, 60).replace(/"/g, "'")}"`, `NOTE ${endedText(said)}${sent}`].join("\n");
}

/**
 * The screen as sap_look shows it, and what it is: the page of a session
 * that has ended says so; a screen read while Web GUI is still busy with a
 * step (one given up on after its timeout) says that it is from before it.
 */
export async function webguiView(session: WebGuiSession, options: LookOptions): Promise<string> {
  // A tab known not to answer is asked once, briefly: said at once while it still does not (SAP-235).
  await session.answering();
  if (!options.id) {
    // The whole screen: the end of the session, the screen and the lock come from one read of the page.
    const r = await lookRead(session, true);
    if (r.ended) return endedView(r.ended, sentBeforeEnd(session));
    // Locked with no screen on the page: what the page shows in its place (SAP's page of a session that is gone, an
    // error page, nothing) is said, not a screen from before the step that will change.
    const shows = r.locked === true && !HAS_SCREEN.test(r.text) ? await pageShows(session) : undefined;
    if (shows?.ended) return endedView(shows.ended, sentBeforeEnd(session));
    const text = options.compact ? compact(r.text, { identity: session.identity, shown: session.shown }) : r.text;
    if (shows) return `${text}\n${noScreenNote(shows.text)}${runningSince(session)} ${NO_SCREEN_NEXT}`;
    return r.locked === true ? `${text}\n${STILL_WORKING}${runningSince(session)}` : text;
  }
  const gone = await session.ended();
  if (gone) return endedView(gone, sentBeforeEnd(session));
  const text = await view(session, options);
  if ((await session.locked()) === true) return `${text}\n${STILL_WORKING}${runningSince(session)}`;
  return text;
}

/**
 * Why no second tab is opened from a Web GUI tab (newSession): the fact of its logon its screen does not show, or shows
 * otherwise than sap_sessions listed it, and what to do then; undefined when it shows the same system, client and user.
 * Discovery can take a system and client from a cookie other tabs share: a new tab needs the ones on this screen. M5
 * (2026-12-22): "Verify the source system and client" while SAP was still working, 5 calls in a loop.
 */
export function notFromHere(live: PageFacts | undefined, source: SessionInfo): string | undefined {
  const again = "wait and look again (sap_look), or ask the user";
  if (!live?.webgui) return `the tab shows no Web GUI screen now, so its system and client cannot be read: ${again}`;
  if (live.logon) return "the tab shows SAP's logon page: the user logs on there first, then send newSession again";
  const missing = [!live.system && "system", !live.client && "client"].filter(Boolean).join(" and ");
  // No program in the header either: SAP has not drawn the screen yet.
  if (missing) return !live.program ? `the tab is still waiting for SAP, so its ${missing} cannot be read: ${again}` : `the tab's screen does not show its ${missing}: ${again}`;
  const listed = "as sap_sessions listed it: call sap_sessions and name the session to open it from";
  if (live.system.toUpperCase() !== source.system?.toUpperCase() || live.client !== source.client) return `the tab shows ${live.system}/${live.client} now, not ${source.system ?? "?"}/${source.client ?? "?"} ${listed}`;
  if (source.user && live.user.toUpperCase() !== source.user.toUpperCase()) return `the tab shows user ${live.user || "(none)"} now, not ${source.user} ${listed}`;
  return undefined;
}

class WebGuiDriver implements Driver {
  constructor(
    public info: SessionInfo,
    private readonly page: Page,
    private readonly env: Env,
  ) {
    if (!extensionMode(env)) this.openWebGuiTab = this.openEntryTab;
  }

  readonly openWebGuiTab?: NonNullable<Driver["openWebGuiTab"]>;

  /**
   * The tab is open, its browser connected, and it is still Web GUI's (not, say, the launchpad now). A tab known not to
   * answer stays this session's: its page cannot have moved, and look and act say it does not answer (SAP-235).
   */
  async valid(): Promise<boolean> {
    if (!this.page.isClosed() && frozenAt(this.page) !== undefined) return true;
    return stillOwned(this.page, "webgui", this.env);
  }

  private get frame(): Frame {
    if (this.page.isClosed()) throw new Error(`${this.info.where} was closed. Call sap_sessions to list the open sessions.`);
    return this.page.mainFrame();
  }

  /** Reads the tab again: after an okcode the transaction differs, and the tab may have left Web GUI. */
  async refresh(): Promise<SessionInfo> {
    // A tab known not to answer is asked once, briefly; while it does not, its last facts stand (look and act say so).
    if (frozenAt(this.page) !== undefined && (await tabAnswers(this.page, this.frame).then(() => false, () => true))) return this.info;
    const f = await facts(this.frame);
    if (!isWebGuiTab(this.page.url(), f)) throw new Error(`${this.info.where} is no longer a Web GUI session. Call sap_sessions to list the open sessions.`);
    this.info = await describe(this.page, this.info.id, f);
    return this.info;
  }

  private async openEntryTab() {
    const source = this.info;
    const address = new URL(this.page.url());
    // Keep the entry path and locale. SAP can put stateful session IDs in the
    // path or query, and transaction commands must go through the guard.
    const path = address.pathname.replace(/\/sap\([^/()]+\)\//i, "/sap/");
    if (!path.toLowerCase().endsWith(WEBGUI_PATH) && !path.toLowerCase().endsWith(WEBGUI_PATH + "/"))
      throw new ActionError("Cannot identify the standard Web GUI start address. Open it in another tab and list sap_sessions.");
    // Discovery can infer a system/client from a cookie shared with other tabs.
    // Opening another session needs the identity shown on this particular screen.
    const live = await facts(this.frame);
    const why = new URL(this.page.url()).origin !== address.origin ? "the tab moved to another address while it was read: look at it again (sap_look)" : notFromHere(live, source);
    if (why || !live) throw new ActionError(`No second tab was opened: ${why ?? "the tab shows no Web GUI screen now"}.`);
    const start = new URL(address.origin);
    start.pathname = path;
    start.searchParams.set("sap-client", live.client);
    const language = address.searchParams.get("sap-language");
    if (language) start.searchParams.set("sap-language", language);

    const tab = await this.page.context().newPage();
    const target = await targetOf(tab);
    if (!target) {
      await tab.close().catch(() => {});
      throw new ActionError("Could not identify the new browser tab. List sap_sessions.");
    }
    const id = "chrome:" + target.id;
    try {
      await tab.goto(start.href, { waitUntil: "domcontentloaded", timeout: 15000 });
      const deadline = Date.now() + 13000;
      while (Date.now() < deadline && new URL(tab.url()).origin === start.origin && await stillOwned(tab, "webgui", this.env)) {
        const f = await facts(tab.mainFrame());
        if (f?.logon || new URL(tab.url()).origin !== start.origin) break;
        if (f?.webgui && f.system && f.client && (!live.user || f.user)) {
          const verified = f.system.toUpperCase() === live.system.toUpperCase() && f.client === live.client &&
            (!live.user || f.user.toUpperCase() === live.user.toUpperCase());
          return { id, verified };
        }
        await new Promise(resolve => setTimeout(resolve, 200));
      }
    } catch {
      // A sign-in or redirect may require the user. Keep the new tab identifiable.
    }
    return { id, verified: false };
  }

  look(options: LookOptions): Promise<string> {
    return webguiView(sessionOf(this.frame), options);
  }

  async assess(action: Action): Promise<Assessment> {
    await sessionOf(this.frame).answering();
    await refuseIfEnded(sessionOf(this.frame));
    if (action.do === "open") {
      const { app } = this.wdaApp(action);
      return { risk: "navigate", reason: `open the Web Dynpro application ${app} at its first screen, in a new tab` };
    }
    return webguiAssessInFrame(this.frame, action);
  }

  focused(): Promise<string | undefined> {
    return webguiFocusInFrame(this.frame);
  }

  act(action: Action): Promise<string> {
    if (action.do === "open") return this.openWdaTab(this.wdaApp(action));
    return act(sessionOf(this.frame), action);
  }

  /**
   * The Web Dynpro application an open names ("/SCMTMS/FRE_ORDER", or its address on this host): Web GUI has none,
   * so it opens in a tab of its own (SAP-139). Anything else is refused with what opens it.
   */
  private wdaApp(action: Action): { app: string; config?: string } {
    const sent = typeof action.app === "string" ? action.app.trim() : "";
    const address = wdaOfAddress(sent);
    if (address && "why" in address) throw new ActionError(`open ${sent.slice(0, 120)}: ${address.why}. Nothing was opened.`);
    if (address?.origin && address.origin.toLowerCase() !== new URL(this.page.url()).origin.toLowerCase()) throw new ActionError(`open ${sent.slice(0, 120)}: that address is on ${address.origin}, and this tab on ${new URL(this.page.url()).origin}; nothing was opened.`);
    if (address?.client && this.info.client && address.client !== this.info.client) throw new ActionError(`open ${sent.slice(0, 120)}: that address is for client ${address.client}, and this tab is logged on to client ${this.info.client}; nothing was opened.`);
    const app = address && "app" in address ? address.app : writtenWdaNameOf(sent);
    if (!app || action.key !== undefined || (address?.config && action.config !== undefined))
      throw new ActionError('In Web GUI, open takes a Web Dynpro application ({"do":"open","app":"/NS/APP"}, opened in a new tab); a transaction opens with {"do":"okcode","value":"/n<transaction>"}.');
    // A name a transaction may have ("/SCWM/MON", "S_ALR_87012326"): an open alone does not say which one is meant.
    const code = !address && action.config === undefined ? transactionOf(app) : undefined;
    if (code) throw new ActionError(`${app} may be a transaction: open it with {"do":"okcode","value":"/n${code}"}, or the Web Dynpro application of that name with its address, {"do":"open","app":"${wdaPath(app)}"}. Nothing was opened.`);
    if (!this.openWebGuiTab) throw new ActionError(`This Web GUI tab cannot open another tab here; nothing was opened. Open ${app} from a Fiori launchpad tab ({"do":"open","app":"${app}"}).`);
    const config = typeof action.config === "string" ? action.config : address && "app" in address ? address.config : undefined;
    return { app, ...(config ? { config } : {}) };
  }

  /** Opens a Web Dynpro application in a new tab, on this tab's host, client and language, and says its session. */
  private async openWdaTab({ app, config }: { app: string; config?: string }): Promise<string> {
    const live = await facts(this.frame);
    const source = this.info;
    if (!live?.webgui || live.logon || !live.system || !live.client || live.system.toUpperCase() !== source.system?.toUpperCase() || live.client !== source.client)
      throw new ActionError("Verify the system and client on this SAP screen (sap_look) before opening another tab; nothing was opened.");
    const language = new URL(this.page.url()).searchParams.get("sap-language") ?? undefined;
    const url = wdaAppUrl(this.page.url(), app, { client: live.client, language, config });
    const tab = await this.page.context().newPage();
    const target = await targetOf(tab);
    const id = target ? `chrome:${target.id}` : "";
    // The app draws its first screen in round trips of its own: its tab's session reads it (sap_use, sap_look).
    const loaded = await tab.goto(url, { waitUntil: "load", timeout: 60_000 }).then(
      () => true,
      () => false,
    );
    const where = id ? `session "${id}"` : "a session sap_sessions lists";
    return `opened ${app} in a new tab, ${where}${loaded ? "" : " (still loading)"}. The screen below is still this tab's; ${id ? `sap_use "${id}"` : "sap_use"} works there.`;
  }

  timing(): string | undefined {
    return this.page.isClosed() ? undefined : sessionOf(this.frame).timingText;
  }

  stayedInPage(): boolean {
    return !this.page.isClosed() && sessionOf(this.frame).stayedInPage;
  }

  screenshot(): Promise<Buffer> {
    return maskedScreenshotTab(this.page, () => this.look({ compact: false, keep: true }));
  }

  /** An OData read from this tab, after the guard (act/odata.ts, surfaces/browser/odata.ts). */
  odataGet(url: string, as: "json" | "text" | "xml", ms: number): Promise<ODataAnswer> {
    return odataGetInTab(this.page, url, as, ms);
  }

  /** What a person does in this tab, from the requests it sends SAP (observe.ts). */
  async watchPerson(busy: () => boolean, on: (step: ObservedStep) => void | Promise<void>): Promise<PersonWatcher> {
    const session = sessionOf(this.frame);
    const page = this.page;
    // The logon language: the guard's words count only in a language it covers.
    const pageFacts = await facts(this.frame);
    const language = pageFacts?.language;
    const mac = pageFacts?.mac;
    const watch = new PersonWatch(
      {
        look: () => webguiView(sessionOf(this.frame), { compact: false }),
        settle: () => session.waitIdle(session.baseQuietMs, false, 0, "answer").catch(() => {}),
        requests: (cb) => {
          const seen = (r: Request) => {
            try {
              if (r.method() !== "POST" || !/\/batch\/json/.test(r.url()) || !fromWebGui(r)) return;
              // No body: the extension kept it back (it carried a password) or Chrome left it out. Still a step.
              cb(r.postData() ?? "");
            } catch {
              // A request that cannot be read is not the person's step to record.
            }
          };
          page.on("request", seen);
          return () => void page.off("request", seen);
        },
        rate: (action, view) => assessAction(action, view, [], { language, mac }),
      },
      busy,
      on,
    );
    await watch.start();
    return watch;
  }

  /** Nothing to release: the tab is the user's, and the Chrome connection is shared with the other surfaces. */
  async close(): Promise<void> {}
}

export function webguiSurface(env: Record<string, string | undefined>): Surface {
  return {
    name: "webgui",
    discover: async (options) => (await discover(env, options)).map((x) => x.info),
    open: async (session) => {
      const tab = (await chromeTabs(env)).find((t) => `chrome:${t.id}` === session.id);
      if (!tab) throw new Error(`${session.where} is not open any more. Call sap_sessions to list the open sessions.`);
      if (!(await stillOwned(tab.page, "webgui", env))) throw new Error(`${session.where} is no longer a Web GUI session. Call sap_sessions to list the open sessions.`);
      return new WebGuiDriver(session, tab.page, env);
    },
    doctor: async () => {
      const checks = await chromeDoctor(env);
      // No browser connected (the SAP window is not open yet): nothing to read, and doctor opens nothing.
      if (checks.some((c) => !c.ok) || !chromeAttached()) return checks;
      // The tabs found; none is doctor's route to say (no SAP tab), once.
      const found = await discover(env).catch(() => []);
      const what = ({ system, client, transaction }: SessionInfo) => [system ? `${system}${client ? ` (${client})` : ""}` : client ? `client ${client}` : "", transaction].filter(Boolean).join(" ") || "no SAP screen";
      if (found.length) checks.push({ ok: true, check: "Web GUI", detail: found.map((x) => `${x.info.where}: ${what(x.info)}`).join("; ") });
      return checks;
    },
    whenEmpty: () => noSessionHint(env),
  };
}
