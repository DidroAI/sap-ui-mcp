/** Which requests of a launchpad page go to SAP for the user's step. */
import type { Page, Request } from "playwright-core";

/** Services of the launchpad itself (personalization, notifications, search, the layered repository): no app's step. */
const LAUNCHPAD_OWN = /\/sap\/(?:opu\/odata4?\/(?:UI2|iwngw)\/|opu\/odata\/sap\/ESH_SEARCH_SRV\b|bc\/(?:ui2|lrep)\/|public\/)/i;
const sapSent = new WeakMap<Page, { n: number }>();

/** The origin of an address; "" when it has none. */
export const originOfUrl = (url: string): string => {
  try {
    return new URL(url).origin;
  } catch {
    return "";
  }
};

/** Is this a request to SAP that may change data: no read (GET, HEAD, OPTIONS), no beacon, none of the launchpad's own services, to the site of the page or of its frame (not an analytics or telemetry site)? */
export function sapRequest(r: Pick<Request, "method" | "resourceType" | "url" | "frame">, pageUrl: string): boolean {
  if (/^(GET|HEAD|OPTIONS)$/i.test(r.method()) || r.resourceType() === "ping" || LAUNCHPAD_OWN.test(r.url())) return false;
  const to = originOfUrl(r.url());
  let from = "";
  try {
    from = originOfUrl(r.frame().url());
  } catch {
    /* a request of no frame (a service worker) */
  }
  return !!to && (to === originOfUrl(pageUrl) || to === from);
}

/**
 * How many requests to SAP that may change data the tab has sent (sapRequest), counted from the first ask on. A step
 * after which one left may have saved (SAP-235).
 */
export function sapRequests(page: Page): number {
  const known = sapSent.get(page);
  if (known) return known.n;
  const c = { n: 0 };
  sapSent.set(page, c);
  if (typeof page.on === "function")
    page.on("request", (r: Request) => {
      if (sapRequest(r, page.url())) c.n++;
    });
  return 0;
}
