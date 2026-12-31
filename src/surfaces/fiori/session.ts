/** Which session a launchpad tab is: its system, client and user, and whether it is logged on. */
import type { Page } from "playwright-core";
import { within } from "../browser/tab.js";
import { type InnerApp, type SessionInfo } from "../../core/types.js";
import { decodeIntent, startGuiTcodes } from "../../guard/guard.js";
import { ui5Info, type Ui5Info } from "./page/shell.js";

/** What the top frame knows about itself; never throws, never waits long. */
export async function pageInfo(page: Page): Promise<Ui5Info> {
  const none: Ui5Info = { ui5: false, launchpad: false, title: "", sources: {} };
  return within(page.mainFrame().evaluate(ui5Info), 8000, none);
}

/**
 * Where an address the launchpad starts goes when that is not the launchpad's own system, for SAP_WRITE_SYSTEMS: a
 * system alias (sap-system=PRD; LOCAL is the launchpad's own), another origin, or not known (null, or an address that
 * does not parse: {}). Undefined: the launchpad's own system.
 */
export function targetApp(url: string | null, page: string): InnerApp | undefined {
  if (url === null) return {};
  const alias = /[?&]sap-system=([^&#;\s]*)/i.exec(decodeIntent(url) ?? url)?.[1]?.trim();
  if (alias && !/^local$/i.test(alias)) return { alias: alias.toUpperCase(), unread: true };
  try {
    const u = new URL(url, page);
    if ((u.protocol === "http:" || u.protocol === "https:") && u.origin !== new URL(page).origin) return { origin: u.origin };
  } catch {
    return {};
  }
  return undefined;
}

/** The address the launchpad starts the app on screen with (its target mapping's), or null; never throws. In the page. */
export async function currentTarget(): Promise<string | null> {
  // biome-ignore lint/suspicious/noExplicitAny: the launchpad's objects
  const c = (window as any).sap?.ushell?.Container;
  const hash = location.hash;
  if (!c?.getServiceAsync || !hash || /^#Shell-home\b/i.test(hash)) return null;
  try {
    const r = await (await c.getServiceAsync("ClientSideTargetResolution")).resolveHashFragment(hash);
    return typeof r?.url === "string" ? r.url : null;
  } catch {
    return null;
  }
}

/**
 * The session line of a tab, from what the page says and its URL. `gui`: the transaction the shown Web GUI frame
 * says it runs. Without it, under #Shell-startGUI, the one the address starts (sap-ui2-tcode): the frame may still load.
 */
export function sessionOf(tab: { id: string; title: string; url: string }, n: number, i: Ui5Info, gui?: string, wda?: string, inner?: SessionInfo["inner"], innerToo = false): SessionInfo {
  const s: SessionInfo = { id: `chrome:${tab.id}`, surface: "fiori", where: `browser tab ${n}`, title: i.title || tab.title };
  let client = i.client;
  try {
    const u = new URL(tab.url);
    s.url = `${u.origin}${u.pathname}`;
    client ??= u.searchParams.get("sap-client") ?? undefined;
  } catch {
    /* not a URL we can parse */
  }
  if (i.system) s.system = i.system;
  if (client) s.client = client;
  if (i.user) s.user = i.user;
  const app = i.intent ?? i.appId;
  if (app) s.transaction = app;
  const hash = tab.url.indexOf("#");
  const started = gui ?? (/^shell-startgui$/i.test(i.intent ?? "") && hash >= 0 ? startGuiTcodes(tab.url.slice(hash))?.[0] : undefined);
  if (started) s.gui = started;
  if (wda) s.wda = wda;
  // `innerToo`: also in a launchpad that names its system, for SAP_WRITE_SYSTEMS (FioriDriver.readsInner), with the
  // system alias its address names (#SalesOrder-manage?sap-system=PRD: the app's data is on that system).
  const alias = innerToo ? targetApp(tab.url, tab.url) : undefined;
  const apps = [...(inner ?? []), ...(alias?.alias ? [alias] : [])];
  if ((!s.system || innerToo) && apps.length) s.inner = apps;
  return s;
}

export const FIORI_LOGGED_OFF =
  "This launchpad tab is not logged on to SAP any more (the logon expired or was closed): SAP answers its requests with a logon (HTTP 401), so the app waits for data that will not come. Nothing more can be done in this tab until the user logs on again (reload the tab); input that was not saved is lost. Tell the user; do not retry.";

/**
 * Is this tab still logged on to SAP? One request the launchpad itself makes at start, with the tab's cookies.
 * It goes through Playwright's request API, not the page: SAP answers an expired logon with 401 and a Basic
 * challenge, and in the page the browser holds that request for a password prompt nobody sees (live
 * 2026-11-20: that is also why the app's own requests never came back). "expired": SAP or the identity
 * provider answered with a logon (401, 403, a redirect elsewhere, a logon form); "unknown": no answer in 5 s,
 * or the path is not there (another launchpad). Never claims more than it saw.
 * The request names the tab's client (its URL's sap-client, else `client`): without it SAP takes the client from
 * the sap-usercontext cookie, which is per host, not per port, so another SAP system on the same host can have
 * set it to another client, where this logon does not exist (live 2026-11-21: ECC client 800 on localhost:8010
 * made a logged-on S/4 tab on localhost:44300 read as expired).
 */
export async function logonState(page: Page, client?: string): Promise<"ok" | "expired" | "unknown"> {
  let url: URL;
  try {
    url = new URL(page.url());
  } catch {
    return "unknown";
  }
  const origin = url.origin;
  if (!/^https?:/.test(origin)) return "unknown";
  const mandt = url.searchParams.get("sap-client") ?? client;
  const q = /^\d{3}$/.test(mandt ?? "") ? `&sap-client=${mandt}` : "";
  try {
    const r = await page.context().request.get(`${origin}/sap/bc/ui2/start_up?shellType=FLP&depth=0${q}`, {
      headers: { "X-Requested-With": "XMLHttpRequest" },
      timeout: 5000,
      maxRedirects: 0,
      failOnStatusCode: false,
      ignoreHTTPSErrors: true,
    });
    const status = r.status();
    if (status === 401 || status === 403) return "expired";
    const to = r.headers().location;
    if (status >= 300 && status < 400 && to) return new URL(to, origin).origin !== origin || /logon|login|saml/i.test(to) ? "expired" : "unknown";
    const type = r.headers()["content-type"] ?? "";
    if (r.ok() && type.includes("json")) return "ok";
    if (r.ok() && type.includes("html") && /<form[^>]*(logon|login)|name="(sap-user|j_username)"/i.test(await r.text())) return "expired";
    return "unknown";
  } catch {
    return "unknown";
  }
}
