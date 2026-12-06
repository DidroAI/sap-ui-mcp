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
import { screenshotTab, within } from "../browser/tab.js";
import { ROW_CAP } from "../core/reads.js";
import { type Action, ActionError, type Assessment, type Driver, type LookOptions, type SessionInfo } from "../core/types.js";
import { LOGON_REFUSAL } from "../core/words.js";
import { cookieIdentity } from "../webgui/screen.js";
import { wdaActOn, wdaKey, wdaScrollTo } from "./act.js";
import { assessWda } from "./assess.js";
import { extractWdaFacts, type WdaFacts } from "./facts.js";
import { extractWda, type WdaControl, type WdaPage, type WdaRow } from "./page.js";
import { wdaControlView, wdaFind, wdaView } from "./view.js";

type Env = Record<string, string | undefined>;

/** A tab Chrome has frozen or discarded never answers: discovery must not wait for it. */
const FACTS_TIMEOUT_MS = 3000;

/** A screen of Web Dynpro reads in some 15 ms (a freight order); a page that does not answer in this time is not read. */
const READ_TIMEOUT_MS = 10_000;

/** What the frame says about itself and its screen, in one round trip; undefined parts when it does not answer in time. */
export async function wdaRead(frame: Frame): Promise<{ facts?: WdaFacts; page?: WdaPage }> {
  const expr = `(() => { const facts = (${extractWdaFacts})(); let page; try { page = facts.logon ? undefined : (${extractWda})(${JSON.stringify({ rows: ROW_CAP })}); } catch (e) { page = undefined; } return { facts, page }; })()`;
  return within(
    Promise.resolve().then(() => frame.evaluate(expr) as Promise<{ facts?: WdaFacts; page?: WdaPage }>),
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

/** Runs in the page: the DOM ids of the focused element and the elements around it, the innermost first. */
function focusChain(): string[] {
  const out: string[] = [];
  for (let e: Element | null = document.activeElement; e && out.length < 40; e = e.parentElement) if (e.id) out.push(e.id);
  return out;
}

/** "S4H (300)" from SAP's session cookie of the frame's address; "" when it does not tell. */
async function systemOf(frame: Frame, f: WdaFacts | undefined): Promise<{ system?: string; client?: string }> {
  const c = await Promise.resolve()
    .then(() => cookieIdentity(frame.page(), frame.url()))
    .catch(() => ({}) as { system?: string; client?: string });
  // The cookie names a logon of this host; the address's client, when it has one, is the one this page runs in.
  if (f?.client && c.client && c.client !== f.client) return { client: f.client };
  return { ...c, ...(f?.client ? { client: f.client } : {}) };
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
  const { facts: f, page } = await wdaRead(frame);
  if (!f || (!f.wda && !f.logon && !isWebdynproUrl(frame.url()))) return null;
  if (f.logon && options.id) throw new ActionError(LOGON_REFUSAL);
  if (options.id) {
    if (!page) throw new ActionError("The Web Dynpro screen could not be read (still loading?). Look again in a moment.");
    if (options.rows) return lookRows(frame, page, options.id, options.rows);
    return wdaControlView(page, options.id);
  }
  const id = await systemOf(frame, f);
  return wdaView(f, page, { compact: options.compact ?? true, system: id.system ? `${id.system}${id.client ? ` (${id.client})` : ""}` : "" });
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

/**
 * Classifies an action on a Web Dynpro frame: read, navigate or commit. Refuses on a logon page. An action on a
 * control finds it first (an ActionError when the id names none or several) and gives its whole stable id, or its
 * place id, as `resolved`: the server acts with that id, on the control judged.
 */
export async function webdynproAssessInFrame(frame: Frame, action: Action): Promise<Assessment> {
  const { facts: f, page } = await wdaRead(frame);
  if (f?.logon) throw new ActionError(LOGON_REFUSAL);
  const ctx = { language: f?.language, app: f?.app, title: f?.title };
  if (action.do === "key") {
    const focus = await within(
      Promise.resolve().then(() => frame.evaluate(focusChain)),
      FACTS_TIMEOUT_MS,
      [] as string[],
    ).catch(() => [] as string[]);
    return assessWda(action, page, { ...ctx, focus: Array.isArray(focus) ? focus.filter((x) => typeof x === "string") : [] });
  }
  if (action.id && !page) throw new ActionError("The Web Dynpro screen could not be read (still loading?). Look again in a moment.");
  return assessWda(action, page, ctx);
}

/** Runs an action on a Web Dynpro frame: a key to the focused element, or an action on the control its id names. */
export async function webdynproActInFrame(frame: Frame, action: Action): Promise<string> {
  if (action.do === "key") {
    if ((await wdaFacts(frame))?.logon) throw new ActionError(LOGON_REFUSAL);
    return wdaKey(frame, action);
  }
  if (["okcode", "open", "grid", "toolbar", "focus"].includes(action.do))
    throw new ActionError(`"${action.do}" does not work in a Web Dynpro app. Use press, set, select, check, combo, f4, tree, scroll or key, with ids from sap_look.`);
  if (!action.id) throw new ActionError(`"${action.do}" needs the id of a control from sap_look.`);
  return wdaActOn(frame, await readPage(frame), action);
}

/** The session line of a Web Dynpro tab. */
export async function describeWda(page: Page, id: string, f: WdaFacts | undefined): Promise<SessionInfo> {
  const url = new URL(page.url());
  const who = f?.logon ? {} : await systemOf(page.mainFrame(), f);
  const client = who.client || f?.client || undefined;
  const title = f?.title || (await page.title().catch(() => ""));
  return {
    id,
    surface: "webdynpro",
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

  /** The tab is open, its browser connected, and it is still a Web Dynpro tab. */
  valid(): Promise<boolean> {
    return stillOwned(this.page, "webdynpro", this.env);
  }

  private get frame(): Frame {
    if (this.page.isClosed()) throw new Error(`${this.info.where} was closed. Call sap_sessions to list the open sessions.`);
    return this.page.mainFrame();
  }

  async refresh(): Promise<SessionInfo> {
    const f = await wdaFacts(this.frame);
    if (!isWebdynproUrl(this.page.url()) && !f?.wda) throw new Error(`${this.info.where} is no longer a Web Dynpro session. Call sap_sessions to list the open sessions.`);
    this.info = await describeWda(this.page, this.info.id, f);
    return this.info;
  }

  async look(options: LookOptions): Promise<string> {
    const r = await webdynproLookInFrame(this.frame, options);
    if (r === null) throw new ActionError(`${this.info.where} does not answer as a Web Dynpro page (still loading?). Look again in a moment, or call sap_sessions.`);
    return r;
  }

  assess(action: Action): Promise<Assessment> {
    return webdynproAssessInFrame(this.frame, action);
  }

  act(action: Action): Promise<string> {
    return webdynproActInFrame(this.frame, action);
  }

  screenshot(): Promise<Buffer> {
    return screenshotTab(this.page);
  }

  /** Nothing to release: the tab is the user's, and the Chrome connection is shared with the other surfaces. */
  async close(): Promise<void> {}
}
