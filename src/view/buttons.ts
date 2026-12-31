/** A button named by its label, in a view. */
import { type Control, isWindowId, type ParsedScreen } from "./screen.js";

/**
 * "Continue (Enter)" -> "Continue": a button's label without the key SAP shows after it.
 * @experimental
 */
export const bareLabel = (label: string): string => label.trimEnd().replace(/\([^()]*\)$/, "").trim();

/**
 * The button a label names on a screen: in the window in front first (a
 * popup covers what is behind it), then anywhere. Within a window, the exact
 * label, then the label without its key ("Continue" for "Continue (Enter)"),
 * then either one in any case. Several buttons at the first rule that finds
 * any: `several`, never a guess. None, while buttons on the screen have not
 * loaded their label (Fiori: a label bound to data that has not come):
 * `unloaded`, those buttons; whether it is there is not known yet.
 * @experimental
 */
export function findButton(screen: ParsedScreen, label: string): { control?: Control; several?: Control[]; unloaded?: Control[] } {
  const want = label.trim();
  const low = want.toLowerCase();
  const buttons = screen.controls.filter((c) => c.type === "button");
  const top = screen.windows.filter((w) => isWindowId(w.id)).at(-1)?.id;
  const rules: ((c: Control) => boolean)[] = [
    (c) => c.label.trim() === want,
    (c) => bareLabel(c.label) === want,
    (c) => c.label.trim().toLowerCase() === low || bareLabel(c.label).toLowerCase() === low,
  ];
  for (const pool of [buttons.filter((c) => c.window === top), buttons])
    for (const rule of rules) {
      const hits = pool.filter(rule);
      if (hits.length === 1) return { control: hits[0] as Control };
      if (hits.length > 1) return { several: hits };
    }
  const unloaded = buttons.filter((c) => c.notLoaded);
  return unloaded.length ? { unloaded } : {};
}
