/**
 * SAP GUI takes function keys as virtual key numbers (SendVKey): 0 Enter,
 * 1 to 12 F1 to F12, 13 to 24 Shift+F1 to Shift+F12, 25 to 36 Ctrl+F1 to
 * Ctrl+F12, 37 to 48 Ctrl+Shift+F1 to Ctrl+Shift+F12, and a few more.
 * An agent may name the key instead ("Enter", "Shift+F3", "Control+s"):
 * this gives the number, the same one for the guard and for the action.
 */
import { functionKeyNumber, NAMED_VKEYS } from "../core/vkeys.js";

/**
 * The keys beyond Enter and the function keys that SAP GUI takes by name (core/vkeys.ts NAMED_VKEYS): Ctrl+E,
 * Ctrl+F, the page keys, Ctrl+G and Ctrl+P. Not Ctrl+C, Ctrl+V and the others: the agent has no use for them.
 */
const SAPGUI_NAMED = [70, 71, 80, 81, 82, 83, 84, 86];
const NAMED: Record<string, number> = {
  enter: 0,
  escape: 12,
  back: 3,
  "control+s": 11,
  ...Object.fromEntries(SAPGUI_NAMED.map((n) => [NAMED_VKEYS[n]!.toLowerCase().replace(/^ctrl\+/, "control+"), n])),
};

/**
 * The virtual keys the DIAG method's input host can type (Send-VKey in
 * src/sapgui-diag/ps/input-lib.ps1): Enter, the 48 function keys, Ctrl+E,
 * Ctrl+F, the page keys, Ctrl+G and Ctrl+P. Scripting sends any key.
 * Keep it in step with Send-VKey.
 */
export const TYPED_VKEYS: ReadonlySet<number> = new Set([...Array.from({ length: 49 }, (_, i) => i), ...SAPGUI_NAMED]);

/** The virtual key number of a key given as a number or a name; undefined when SAP GUI has no such key. */
export function vkeyNumber(key: unknown): number | undefined {
  if (typeof key === "number") return Number.isInteger(key) && key >= 0 && key <= 99 ? key : undefined;
  if (typeof key !== "string") return undefined;
  const s = key.replace(/\s+/g, "").toLowerCase().replace(/^ctrl\+/, "control+");
  if (/^\d{1,2}$/.test(s)) return Number(s);
  const named = Object.hasOwn(NAMED, s) ? NAMED[s] : undefined;
  if (named !== undefined) return named;
  // F13 to F24, as a keyboard with 24 function keys names them: SAP's vkeys 13 to 24 (Shift+F1 to Shift+F12).
  const high = /^f(1[3-9]|2[0-4])$/.exec(s);
  if (high) return Number(high[1]);
  return functionKeyNumber(s);
}

/**
 * Tab or Shift+Tab, which SAP GUI has no virtual key for: they move the
 * cursor to the next (previous) field in SAP GUI and send nothing to SAP.
 * Undefined for any other key.
 */
export function tabKey(key: unknown): "tab" | "backtab" | undefined {
  if (typeof key !== "string") return undefined;
  const s = key.replace(/\s+/g, "").toLowerCase();
  if (s === "tab") return "tab";
  if (s === "shift+tab") return "backtab";
  return undefined;
}

/**
 * The answer to a key SAP GUI has no virtual key for ("Control+a"): nothing can be sent, so it is no write to hand
 * over (0.7.2 release check, INV-06: the user was asked to press Ctrl+A). Names the keys there are, and what instead.
 */
export const noSuchKey = (key: unknown): string =>
  `${String(key)} is not a key of SAP GUI, so nothing was sent. SAP GUI's keys: Enter, F1 to F12 (also with Shift, Ctrl or Ctrl+Shift), Ctrl+S, Ctrl+E, Ctrl+F, Ctrl+G, Ctrl+P, PageUp, PageDown, Tab. For what the key does elsewhere (select all, copy), use the screen's button or menu entry for it.`;
