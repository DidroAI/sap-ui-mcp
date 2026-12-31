/**
 * The OData read inside a tab (SAP-49): the page's own fetch, so the browser sends the user's cookies, client
 * certificate and proxy as it does for the app. Called by the Web GUI and Fiori drivers' `odataGet` only, after the
 * guard (guard/guard.ts decideOData). The method is fixed to GET and the only header is Accept, chosen from three; no
 * redirect is followed (a logon page, another origin), and a tab that is at another origin than the one judged sends
 * nothing. SAP's 401 with a Basic challenge (an expired logon) comes back as an answer, not as a password prompt.
 */
import type { CDPSession, Page } from "playwright-core";
import type { ODataAnswer } from "../../core/types.js";
import { browserReach } from "./chrome.js";
import { within } from "./tab.js";

/** The most of an answer taken from the tab: more is cut and said (`cut`). */
export const ODATA_MAX = 10_000_000;

const ACCEPT = { json: "application/json", text: "text/plain, */*;q=0.1", xml: "application/xml" } as const;

/** Runs in the page: one GET of `url`, of the page's origin only. */
async function getInPage(a: { url: string; origin: string; accept: string; ms: number; max: number }): Promise<ODataAnswer> {
  const u = new URL(a.url, location.href);
  if (location.origin !== a.origin || u.origin !== a.origin) return { moved: location.origin };
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), a.ms);
  try {
    const r = await fetch(u.href, { method: "GET", credentials: "same-origin", redirect: "manual", cache: "no-store", headers: { Accept: a.accept }, signal: stop.signal });
    if (r.type === "opaqueredirect") return { redirect: true };
    const text = await r.text();
    return { status: r.status, statusText: r.statusText, type: r.headers.get("content-type") ?? "", body: text.length > a.max ? text.slice(0, a.max) : text, cut: text.length > a.max };
  } catch (e) {
    return { error: stop.signal.aborted ? `no answer within ${a.ms} ms` : String((e as Error)?.message ?? e) };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * SAP answers an expired logon with 401 and a Basic challenge, and in the page Chrome holds that request for a password
 * prompt (surfaces/fiori/session.ts logonState): for this one address a DevTools session of its own cancels the challenge, so the
 * fetch gets SAP's 401. Not through the extension, whose relay gives no session of its own: Chrome asks the user there.
 * Gives what ends the session.
 */
async function noPasswordPrompt(page: Page, url: string): Promise<() => Promise<void>> {
  let cdp: CDPSession | undefined;
  try {
    if (browserReach() === "extension") return async () => {};
    const s = await page.context().newCDPSession(page);
    cdp = s;
    s.on("Fetch.requestPaused", (e) => void s.send("Fetch.continueRequest", { requestId: e.requestId }).catch(() => {}));
    s.on("Fetch.authRequired", (e) => void s.send("Fetch.continueWithAuth", { requestId: e.requestId, authChallengeResponse: { response: "CancelAuth" } }).catch(() => {}));
    // The address exactly: "*" and "?" are wildcards there.
    await s.send("Fetch.enable", { patterns: [{ urlPattern: url.replace(/[\\*?]/g, "\\$&") }], handleAuthRequests: true });
  } catch {
    // No session (an older browser, a closed tab): the read goes as it would without it.
  }
  return async () => {
    await cdp?.detach().catch(() => {});
  };
}

/** One OData GET from inside `page`'s main frame (see the module comment). A tab that does not answer gives `error`. */
export async function odataGetInTab(page: Page, url: string, as: keyof typeof ACCEPT, ms: number): Promise<ODataAnswer> {
  const origin = new URL(url).origin;
  const done = await noPasswordPrompt(page, url);
  try {
    return await within(
      page.mainFrame().evaluate(getInPage, { url, origin, accept: ACCEPT[as], ms, max: ODATA_MAX }),
      ms + 5000,
      { error: `the tab did not answer within ${ms + 5000} ms` },
    );
  } finally {
    await done();
  }
}
