/** The keys a key action may name on Fiori and Web Dynpro, and what each is rated. */
import type { Action, Risk } from "./types.js";

/** Keys the Fiori driver knows, by the name Playwright presses. */
export const KEYS: Record<string, { press: string; risk: Risk }> = {
  enter: { press: "Enter", risk: "navigate" },
  space: { press: "Space", risk: "navigate" },
  escape: { press: "Escape", risk: "navigate" },
  esc: { press: "Escape", risk: "navigate" },
  tab: { press: "Tab", risk: "read" },
  "shift+tab": { press: "Shift+Tab", risk: "read" },
  f4: { press: "F4", risk: "read" },
  arrowdown: { press: "ArrowDown", risk: "read" },
  arrowup: { press: "ArrowUp", risk: "read" },
  arrowleft: { press: "ArrowLeft", risk: "read" },
  arrowright: { press: "ArrowRight", risk: "read" },
  pagedown: { press: "PageDown", risk: "read" },
  pageup: { press: "PageUp", risk: "read" },
  home: { press: "Home", risk: "read" },
  end: { press: "End", risk: "read" },
  back: { press: "Back", risk: "navigate" },
  // In a field or on a token they edit unsaved input; anywhere else they may delete what is selected (see assessAction).
  delete: { press: "Delete", risk: "navigate" },
  backspace: { press: "Backspace", risk: "navigate" },
  "control+s": { press: "Control+s", risk: "commit" },
  "control+enter": { press: "Control+Enter", risk: "commit" },
};
/** SAP GUI virtual keys an agent may send out of habit: 0 Enter, 3 Back, 4 F4, 11 Save, 12 Cancel. */
const VKEYS: Record<number, string> = { 0: "enter", 3: "back", 4: "f4", 11: "control+s", 12: "escape" };

/** The key of a key action, normalised to an entry of KEYS (or undefined). */
export function keyOf(action: Action): { name: string; press: string; risk: Risk } | undefined {
  const k = action.key ?? action.value;
  const raw = typeof k === "number" || /^\d+$/.test(String(k ?? "")) ? VKEYS[Number(k)] : String(k ?? "");
  const name = (raw ?? "")
    .toLowerCase()
    .replace(/\s+/g, "")
    .replace(/^ctrl\+/, "control+")
    .replace(/^return$/, "enter");
  const e = KEYS[name];
  return e ? { name, ...e } : undefined;
}
