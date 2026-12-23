/**
 * The OData read inside a tab (SAP-49): the page's own fetch, so the browser sends the user's cookies, client
 * certificate and proxy as it does for the app. Called by the Web GUI and Fiori drivers' `odataGet` only, after the
 * guard (core/guard.ts decideOData). The method is fixed to GET and the only header is Accept, chosen from three; no
 * redirect is followed (a logon page, another origin), and a tab that is at another origin than the one judged sends
 * nothing.
 */
import type { Page } from "playwright-core";
import type { ODataAnswer } from "../core/types.js";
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

/** One OData GET from inside `page`'s main frame (see the module comment). A tab that does not answer gives `error`. */
export function odataGetInTab(page: Page, url: string, as: keyof typeof ACCEPT, ms: number): Promise<ODataAnswer> {
  const origin = new URL(url).origin;
  return within(
    page.mainFrame().evaluate(getInPage, { url, origin, accept: ACCEPT[as], ms, max: ODATA_MAX }),
    ms + 5000,
    { error: `the tab did not answer within ${ms + 5000} ms` },
  );
}
