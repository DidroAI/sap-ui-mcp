/**
 * SAP virtual keys as Web GUI takes them, and what an action that sent
 * nothing to SAP says. Pure: no page, so the guard (assess.ts) and the
 * reader share it without importing each other.
 */
import { ActionError, type Action } from "../core/types.js";
import { vkeyName } from "../core/vkeys.js";
import { lastSegment } from "../core/ids.js";

/**
 * The keys beyond Enter and the function keys that Web GUI sends (core/vkeys.ts NAMED_VKEYS): Ctrl+E, Ctrl+F and
 * the page keys. Not Ctrl+G and Ctrl+P, which SAP GUI sends: the browser keeps them (find next, print the page).
 */
const WEBGUI_NAMED = new Set([70, 71, 80, 81, 82, 83]);

/** SAP virtual keys (sendVKey) as keyboard keys in Web GUI. */
export function vkey(k: unknown): string {
  // "Back" is SAP's Back (F3), as on the other surfaces.
  if (typeof k === "string" && /^back$/i.test(k)) return "F3";
  // F12 is Cancel; Web GUI takes it as Escape (the browser keeps F12 for itself), as key 12 is sent.
  if (typeof k === "string" && /^f12$/i.test(k)) return "Escape";
  if (typeof k === "string" && !/^\d+$/.test(k)) return k;
  const n = Number(k);
  if (n === 11) return "Control+s";
  if (n === 12) return "Escape";
  // SAP's name, as Playwright spells it: "Ctrl+Shift+F4" -> "Control+Shift+F4", "Ctrl+E" -> "Control+e".
  const name = n <= 48 || WEBGUI_NAMED.has(n) ? vkeyName(n) : undefined;
  if (name !== undefined) return name.replace(/^Ctrl\+/, "Control+").replace(/\+([A-Z])$/, (_m: string, c: string) => `+${c.toLowerCase()}`);
  throw new ActionError(`unknown virtual key ${k}`);
}

/**
 * A key as Web GUI on macOS takes it: there SAP's Ctrl is the Cmd key (the page writes "Cmd S" for Save), and
 * Control+F8 does something else (GitHub #236: VA21's Ctrl+F8 opened MM03 instead of the incompletion log).
 * "Control+F8" -> "Meta+F8"; a key without Control as it is.
 */
export function macKey(key: string): string {
  return key.replace(/(^|\+)Control\+/, "$1Meta+").replace(/Meta\+(.*)Meta\+/, "Meta+$1");
}

/**
 * A key on macOS as the SAP key it stands for: Meta (Cmd) is SAP's Ctrl there. "Meta+F8" -> "Control+F8",
 * "Shift+Meta+F2" -> "Control+Shift+F2", "Meta+s" -> "Control+s" (Save). A number, or a key without Meta, as it is.
 * The guard judges the function: on macOS Meta+F8 is the incompletion log Ctrl+F8 is, and Meta+S is Save.
 */
export function controlOfMac<K>(k: K): K | string {
  if (typeof k !== "string" || !/(^|\+)\s*(meta|cmd|command)\s*\+/i.test(k)) return k;
  const parts = k.split("+").map((p) => p.trim());
  const base = parts.pop() ?? "";
  const mods = new Set(parts.map((p) => (/^(meta|cmd|command|control|ctrl)$/i.test(p) ? "Control" : /^alt$/i.test(p) ? "Alt" : /^shift$/i.test(p) ? "Shift" : p)));
  return [...["Control", "Alt", "Shift"].filter((m) => mods.has(m)), ...[...mods].filter((m) => !["Control", "Alt", "Shift"].includes(m)), base].join("+");
}

/** Does Web GUI run as on macOS: the page says so (data-sap-ls-system-platform="Macintosh"), else the browser does. Runs in the page. */
export function macPage(): boolean {
  const platform = document.documentElement.getAttribute("data-sap-ls-system-platform");
  return /mac/i.test(platform ?? navigator.platform);
}

/** The keyboard key of each virtual key, the other way round ("f8" -> 8, "escape" -> 12); F11 is SAP's Save too. */
const VKEY_NUMBERS = new Map<string, number>([["f11", 11]]);
for (let n = 0; n <= 99; n++) {
  let key: string;
  try {
    key = vkey(n).toLowerCase();
  } catch {
    continue; // not a virtual key
  }
  VKEY_NUMBERS.set(key, n);
}

/**
 * The virtual key a key action sends, by number or spelled: 8 and "F8" are 8,
 * "Escape" and "F12" are 12, "Shift+F3" is 15. A toolbar button btn[N] is
 * bound to virtual key N, so the two spellings press the same button.
 * Undefined for a key that has no number (Tab, the arrows).
 */
export function vkeyNumber(k: unknown): number | undefined {
  if (typeof k === "number") return k;
  try {
    return VKEY_NUMBERS.get(vkey(k).replace(/\s+/g, "").toLowerCase());
  } catch {
    return undefined;
  }
}

/** Keys that only move in the page (the focus, the cursor, a checkbox): Web GUI sends SAP nothing for them. */
export const LOCAL_KEY = /^(Shift\+)?(Tab|Arrow(Up|Down|Left|Right)|Space|Home|End|Backspace|Delete|Insert)$/;

/**
 * What the answer says when an action sent no request with a step to SAP:
 * SAP did nothing, whatever the page shows. Undefined for actions that
 * never send one (typing, the focus, listing a dropdown's entries). The
 * reader says it only when no frame of the page sent a request (reader.ts):
 * it is never said where what reached SAP is not known.
 */
export function nothingSent(a: Action): string | undefined {
  if (a.do === "set" || a.do === "focus" || a.do === "scroll" || (a.do === "combo" && a.key === undefined && a.value === undefined)) return undefined;
  if (a.do === "key") {
    const k = vkey(a.key ?? a.value);
    if (LOCAL_KEY.test(k)) return "(A key that moves in the page: nothing was sent to SAP.)";
    return "Nothing was sent to SAP: this key does nothing on this screen (or the browser kept it). The screen is as it was.";
  }
  // A box ticked, a radio button chosen or a table row selected: Web GUI keeps it in the page until the next step,
  // which is how SAP works (live 2026-11-21: MM02's "Select View(s)" row answered "Nothing was sent", then Enter went on).
  // So is an entry chosen in a dropdown that has no function code of its own (VA02's delivery block, live 2026-11-21).
  if (a.do === "check" || a.do === "combo" || (a.do === "select" && (a.row !== undefined || /^rad/.test(lastSegment(String(a.id ?? ""))))))
    return "(Set in the page: SAP gets it with the next Enter or key.)";
  // A tree node selected: Web GUI sends the selection with the next step, as it does a row's (live 2026-12-15: VA03's
  // document flow, select, then Status overview showed the order's status; the answer had said "Nothing was sent").
  if (a.do === "tree" && a.how === "select" && (a.col === undefined || a.col === "")) return "(Set in the page: the node is selected; SAP gets it with the next button or key.)";
  // A double-click on a node that SAP did not hear: the node may act on one of its items, or on a button for the selection.
  if (a.do === "tree" && (a.how ?? "double") === "double" && (a.col === undefined || a.col === ""))
    return 'Nothing was sent to SAP: the tree took the double-click in the page only. Try one of the node\'s items ("col", as its line lists them), or "select" it and press the screen\'s button for it.';
  return "Nothing was sent to SAP for this action: what changed (if anything) changed only in the page.";
}

/**
 * What an action that sent SAP nothing says once the page is read again:
 * the page changed (a value help closed and filled its field, live
 * 2026-11-23 on an F4 hit list), so the step is done there and SAP gets it
 * with the next Enter; or the page is as it was. "Nothing was sent to SAP"
 * after a pick that worked made a success sound like a failure.
 */
export function inPageOutcome(before: string, now: string): string | undefined {
  const body = (v: string) => v.split("\n").slice(1).join("\n");
  if (!before || !now || body(before) === body(now)) return undefined;
  const popups = (v: string) => (v.match(/^WINDOW wnd\[[1-9]\d*\]/gm) ?? []).length;
  return popups(now) < popups(before)
    ? "(Done in the page: the popup closed. SAP gets what it set with the next Enter or key.)"
    : "(Done in the page: SAP gets it with the next Enter or key.)";
}

/** "x", "true", "1", "on", "yes" turn a checkbox or a row selection on; no value at all does too. */
export const wantsOn = (value: unknown): boolean => value === undefined || /^(x|true|1|on|yes)$/i.test(String(value));
