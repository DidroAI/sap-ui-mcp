/**
 * What the "value" of a "check" (and of a "select" with a row) says: on or off. Every surface reads it here, and so do
 * the exports of a recording.
 */
import { ActionError } from "./types.js";

/**
 * true, "x", "on", "yes" and 1 tick; false, "off", "no", 0 and "" (or a space, SAP's own "off") untick, in any case; no
 * value at all ticks. Undefined for anything else.
 */
export function tickOf(value: unknown): boolean | undefined {
  if (value === undefined || value === null) return true;
  const v = String(value).trim().toLowerCase();
  if (/^(x|true|1|on|yes)$/.test(v)) return true;
  return /^(false|0|off|no|)$/.test(v) ? false : undefined;
}

/** `tickOf`, with a value that is neither refused: a guess would tick or untick a box nobody named. */
export function wantsOn(value: unknown): boolean {
  const on = tickOf(value);
  if (on === undefined) throw new ActionError(`"value" ${JSON.stringify(String(value).slice(0, 40))} says neither on nor off, so nothing was changed: true ticks or selects (also "x", "on", "yes", 1), false clears (also "off", "no", 0, "").`);
  return on;
}
