/**
 * A control of a window behind a modal popup. SAP GUI scripting takes the call on it and SAP ignores it: the
 * answer said "select tabpTAB2" while the popup stayed open and the tab did not change (field test 2026-12-12,
 * six runs). Web GUI refuses the same action (surfaces/webgui/popups.ts behindPopup); this says it in the same words.
 */
import type { Screen } from "./facts.js";
import { relativeId } from "./resolve.js";

const clean = (s: string | undefined) => (s ?? "").replace(/\s+/g, " ").trim();

const windowNumber = (id: string): number => {
  const m = /^wnd\[(\d+)\]/.exec(id);
  return m ? Number(m[1]) : -1;
};

/** The window that lists control `id`, else the one its id names; -1 when neither. */
function windowOf(screen: Screen, id: string): number {
  const own = screen.windows.find((w) => w.controls.some((c) => c.id === id));
  return windowNumber(own?.id ?? id);
}

/** `wnd[1] "Currency Key"`, with its buttons as the view names them. */
export function popupName(screen: Screen, windowId: string): string {
  const w = screen.windows.find((x) => x.id === windowId);
  const buttons = (w?.controls ?? [])
    .filter((c) => c.type === "GuiButton" && c.changeable !== false)
    .map((c) => {
      const text = clean(c.text);
      const tip = clean(c.tip);
      const name = tip && (!text || tip.startsWith(text)) ? tip : text;
      return `${c.id} "${name.replace(/"/g, "'")}"`;
    });
  const list = buttons.slice(0, 8).join(", ") + (buttons.length > 8 ? ", ..." : "");
  return `${windowId} "${clean(w?.title)}"${list ? ` (its buttons: ${list})` : ""}`;
}

/**
 * The modal popup in front of the main window ("wnd[1]"), or undefined: wnd[0] is active, or the window in front
 * is an amodal one (a GuiMainWindow other than wnd[0]), which leaves the windows behind it usable.
 */
export function modalFront(screen: Screen): string | undefined {
  const active = screen.activeWindow ?? "wnd[0]";
  if (windowNumber(active) <= 0) return undefined;
  const type = screen.windows.find((w) => w.id === active)?.controls.find((c) => c.id === active)?.type;
  return type === "GuiMainWindow" ? undefined : active;
}

/**
 * Why an action on control `id` cannot run while a modal popup is in front of its window, or undefined: the
 * control is in the popup (or one above it), or the window in front is no modal one.
 */
export function behindPopup(screen: Screen, id: string, doing: string): string | undefined {
  const active = modalFront(screen);
  if (!active) return undefined;
  const front = windowNumber(active);
  const rel = relativeId(id);
  const w = windowOf(screen, rel);
  if (w < 0 || w >= front) return undefined;
  return `${rel} is behind a popup, so "${doing}" was not done: ${popupName(screen, active)} is open and SAP takes nothing in the window behind it. Answer the popup first.`;
}
