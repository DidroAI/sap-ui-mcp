/**
 * The browser window a tab is in, when an action or a picture does not go through (GitHub #137). Chrome paints nothing
 * in a minimised window: a click waits for a control that never shows, a screenshot never comes. document's
 * visibilityState cannot tell (focus emulation, tab.ts keepFocused, makes the page "visible"): the window's own state
 * is asked through CDP (Browser.getWindowForTarget). The server's own SAP window (SAP_BROWSER=launch) is restored and
 * the step tried once more; the user's window is theirs to bring back, and the answer says so. The extension's relay
 * has no Browser domain: there the answer only names what may be wrong.
 */
import type { Page } from "playwright-core";
import { ActionError } from "../../core/types.js";
import { browserReach } from "./chrome.js";
import { within } from "./tab.js";

export const MINIMISED = "The browser window is minimised: ask the user to restore it, then act again.";
export const COVERED = "The browser window may be covered by another window: ask the user to bring it to the front, then act again.";
/** Where the window's state cannot be read (the extension): what may be wrong, and what to do. */
export const WINDOW_HINT = "If the browser window is minimised or covered, ask the user to bring it to the front, then act again.";

/** The part of a CDP session this needs. */
export interface WindowCdp {
  send(method: string, params?: Record<string, unknown>): Promise<unknown>;
  detach(): Promise<void>;
}

export interface WindowAccess {
  reach: () => "own" | "extension" | "other" | undefined;
  cdp: (page: Page) => Promise<WindowCdp>;
}

/** How the surfaces reach the window: the browser connection's. Tests put a fake in its place. */
export const windowAccess: WindowAccess = {
  reach: browserReach,
  cdp: (page) => page.context().newCDPSession(page) as Promise<WindowCdp>,
};

/**
 * "restored": the server's own window was minimised and is shown again, try once more; "minimised": a window the server
 * does not own is (MINIMISED); "shown": it is not minimised; "extension": the extension's relay cannot tell; "unknown": no
 * answer (no browser connected, the tab closed).
 */
export type WindowState = "restored" | "minimised" | "shown" | "extension" | "unknown";

export async function windowCheck(page: Page, access: WindowAccess = windowAccess): Promise<WindowState> {
  const reach = access.reach();
  if (reach === "extension") return "extension";
  let late = false;
  const ask = async (): Promise<WindowState> => {
    const cdp = await access.cdp(page);
    try {
      const w = (await cdp.send("Browser.getWindowForTarget")) as { windowId?: number; bounds?: { windowState?: string } };
      if (w.bounds?.windowState !== "minimized") return w.bounds?.windowState ? "shown" : "unknown";
      // Restored only while the answer is still awaited: past the time limit the step was already said to fail.
      if (reach !== "own" || w.windowId === undefined || late) return "minimised";
      await cdp.send("Browser.setWindowBounds", { windowId: w.windowId, bounds: { windowState: "normal" } });
      // Chrome paints the window again on its next frame.
      await new Promise((r) => setTimeout(r, 300));
      return "restored";
    } finally {
      // Detached also when it answers after the time limit.
      await cdp.detach().catch(() => {});
    }
  };
  const state = await within(ask(), 3000, "unknown" as WindowState);
  if (state === "unknown") late = true;
  return state;
}

/** What to add to an action that did not go through, by the window's state: "" where nothing is known to be wrong. */
export function windowNote(state: WindowState): string {
  return state === "minimised" ? MINIMISED : state === "extension" ? WINDOW_HINT : "";
}

/**
 * A PNG of the tab. Chrome does not paint a minimised window, nor a tab in the background: the window is checked
 * (windowCheck), the tab brought to the front, and the picture taken once more. One that still does not come says why.
 */
export async function screenshotTab(page: Page, access: WindowAccess = windowAccess, ms = 8000): Promise<Buffer> {
  const shot = () => page.screenshot({ type: "png", timeout: ms });
  // A timeout, or Chrome's own refusal for a page it does not paint.
  const late = (e: unknown) => /Timeout|Unable to capture screenshot/i.test(e instanceof Error ? e.message : String(e));
  try {
    return await shot();
  } catch (e) {
    if (!late(e)) throw e;
  }
  const state = await windowCheck(page, access);
  if (state === "minimised") throw new ActionError(`The screenshot did not come within ${ms / 1000} s. ${MINIMISED}`);
  if (state === "restored") {
    try {
      return await shot();
    } catch (e) {
      if (!late(e)) throw e;
    }
  }
  await page.bringToFront().catch(() => {});
  try {
    return await shot();
  } catch (e) {
    if (!late(e)) throw e;
    throw new ActionError(`The screenshot did not come within ${ms / 1000} s. ${state === "shown" || state === "restored" ? COVERED : WINDOW_HINT}`);
  }
}
