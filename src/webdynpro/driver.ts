/**
 * The Web Dynpro driver: one Web Dynpro ABAP frame, the main frame of its own
 * tab or a frame the Fiori driver hands in (a Web Dynpro app inside the
 * launchpad).
 *
 * The view reads the screen's controls (page.ts, view.ts). The judge does
 * not know them yet: only focus keys (Tab, Shift+Tab, arrows) are reads;
 * every other action is rated commit, "so what it does is unknown", and with
 * writes off nothing else runs. The only actions that can run (with writes
 * on) are keys.
 */
import type { Frame, Page } from "playwright-core";
import { stillOwned } from "../browser/chrome.js";
import { isWebdynproUrl, tabWhere } from "../browser/classify.js";
import { screenshotTab, within } from "../browser/tab.js";
import { ROW_CAP } from "../core/reads.js";
import { type Action, ActionError, type Assessment, type Driver, type LookOptions, type SessionInfo } from "../core/types.js";
import { LOGON_REFUSAL } from "../core/words.js";
import { keyOf } from "../fiori/risk.js";
import { cookieIdentity } from "../webgui/screen.js";
import { extractWdaFacts, type WdaFacts } from "./facts.js";
import { extractWda, type WdaPage } from "./page.js";
import { wdaControlView, wdaView } from "./view.js";

type Env = Record<string, string | undefined>;

/** Keys that only move the focus: reads wherever they land. */
const FOCUS_KEYS = new Set(["tab", "shift+tab", "arrowdown", "arrowup", "arrowleft", "arrowright"]);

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

/**
 * An action on a Web Dynpro screen, judged without knowing its controls: a key that only moves the focus is a read;
 * anything else may run any function of the app, so it is a commit. Pure.
 */
export function assessWda(action: Action): Assessment {
  if (action.do === "key") {
    const k = keyOf(action);
    if (k && FOCUS_KEYS.has(k.name)) return { risk: "read", reason: `key ${k.press}` };
    const name = k?.press ?? JSON.stringify(action.key ?? action.value ?? "");
    return { risk: "commit", reason: `key ${name} in a Web Dynpro app, whose controls this server does not judge yet, so what it does is unknown` };
  }
  return { risk: "commit", reason: `"${action.do}" in a Web Dynpro app, whose controls this server does not judge yet, so what it does is unknown` };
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

/**
 * The screen of a Web Dynpro frame as text (compact by default); null if the frame is not Web Dynpro. With
 * `options.id`, that control alone, with all its rows and entries.
 */
export async function webdynproLookInFrame(frame: Frame, options: Partial<LookOptions> = {}): Promise<string | null> {
  const { facts: f, page } = await wdaRead(frame);
  if (!f || (!f.wda && !f.logon && !isWebdynproUrl(frame.url()))) return null;
  if (f.logon && options.id) throw new ActionError(LOGON_REFUSAL);
  if (options.id) {
    if (!page) throw new ActionError("The Web Dynpro screen could not be read (still loading?). Look again in a moment.");
    return wdaControlView(page, options.id, options.rows);
  }
  const id = await systemOf(frame, f);
  return wdaView(f, page, { compact: options.compact ?? true, system: id.system ? `${id.system}${id.client ? ` (${id.client})` : ""}` : "" });
}

/** The application a Web Dynpro frame runs ("/SCMTMS/FRE_ORDER"); undefined when it does not say. */
export async function webdynproAppInFrame(frame: Frame): Promise<string | undefined> {
  return (await wdaFacts(frame))?.app || undefined;
}

/** Classifies an action on a Web Dynpro frame: read, navigate or commit. Refuses on a logon page. */
export async function webdynproAssessInFrame(frame: Frame, action: Action): Promise<Assessment> {
  if ((await wdaFacts(frame))?.logon) throw new ActionError(LOGON_REFUSAL);
  return assessWda(action);
}

/** What the driver can run: keys, to the focused element of the frame's page. */
export async function webdynproActInFrame(frame: Frame, action: Action): Promise<string> {
  if ((await wdaFacts(frame))?.logon) throw new ActionError(LOGON_REFUSAL);
  if (action.do !== "key")
    throw new ActionError(`"${action.do}" is not available in Web Dynpro apps yet: only keys can be sent. sap_look shows the screen; tell the user what you would have done.`);
  const k = keyOf(action);
  if (!k || k.name === "back") throw new ActionError(`Unknown key ${JSON.stringify(action.key ?? action.value ?? "")} for a Web Dynpro app. Keys: Enter, Space, Escape, Tab, Shift+Tab, F4, arrows, PageUp, PageDown, Home, End, Delete, Backspace.`);
  await frame.page().keyboard.press(k.press);
  return `key ${k.press}; ${await idle(frame)}`;
}

/** Waits until Web Dynpro's busy indicator (#ur-loading) is gone, at most `ms`. */
async function idle(frame: Frame, ms = 15_000): Promise<string> {
  const t0 = Date.now();
  await frame.waitForTimeout(150);
  const busy = () =>
    frame
      .evaluate(() => {
        const e = document.getElementById("ur-loading");
        if (!e) return false;
        const s = getComputedStyle(e);
        return s.display !== "none" && s.visibility !== "hidden";
      })
      .catch(() => false);
  while (Date.now() - t0 < ms && (await busy())) await frame.waitForTimeout(100);
  return Date.now() - t0 >= ms ? `Web Dynpro still busy after ${Math.round(ms / 1000)} s: look again in a moment` : "idle";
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
