/** Tabs an action opened. */
import type { Page } from "playwright-core";
import { targetOf } from "../browser/chrome.js";

/** The tabs each page opened (window.open, a link with target=_blank, also from its frames), in order, since first asked. */
const openedTabs = new WeakMap<Page, Page[]>();
export function tabsOpenedBy(page: Page): Page[] {
  let tabs = openedTabs.get(page);
  if (!tabs) {
    const list: Page[] = [];
    tabs = list;
    openedTabs.set(page, list);
    // Playwright's "popup" names the opener page also for a window its frames opened.
    if (typeof page.on === "function") page.on("popup", (p) => list.push(p));
  }
  return tabs;
}

/**
 * What the answer says of tabs an action opened (GitHub #137: a link or an app that opens a new tab answered "NO CHANGE",
 * and the agent did not know where its app went): each new tab by its session id and address without its query.
 */
export async function newTabsNote(tabs: Page[]): Promise<string> {
  const lines: string[] = [];
  for (const p of tabs) {
    // A new tab starts at about:blank: its address comes with its first load.
    await p.waitForLoadState("domcontentloaded", { timeout: 3000 }).catch(() => {});
    // A tab that closed itself again (a sign-on or a download): no session to name.
    if (p.isClosed?.()) {
      lines.push("(A new tab opened and closed again.)");
      continue;
    }
    const target = await targetOf(p).catch(() => undefined);
    let url = "";
    try {
      url = /^https?:/.test(p.url()) ? p.url().replace(/[?#].*$/, "") : "";
    } catch {
      /* closed meanwhile */
    }
    const id = target ? `chrome:${target.id}` : "";
    const named = [id, url].filter(Boolean).join(", ");
    lines.push(`(A new tab opened${named ? `: ${named}` : ""}. The screen below is still this tab's; if the new one is an SAP session, ${id ? `sap_use "${id}"` : "sap_sessions lists it and sap_use"} works there.)`);
  }
  return lines.join("\n");
}
