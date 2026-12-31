/**
 * Whether the screen is in change mode, said under the view's header (SAP-141). Customizing views opened from the IMG
 * or by their transaction (OVAK, OVA8, VOV4) come up as "Change View ...", and with writes off the agent could not
 * tell from the screen that it prepares and the user saves: the open-ended field test of 2026-12-15 had 22 of 64 runs say
 * so in their feedback, and some spent a call on it.
 *
 * The rule is the guard's for "open for change" (Assessment.editing, surfaces/sapgui/assess.ts and surfaces/webgui/assess.ts): Save is
 * on offer in the main window's system toolbar (SAP greys it out where nothing can be saved), and the screen is no
 * selection screen and runs no report (Execute, F8), where Save keeps a variant; here also not a classic list, nor a
 * Save named for a variant (SE16N calls F8 "Online"). It reads the view, compact or full,
 * so it holds for any screen and any logon language. Text only: no verdict depends on it.
 */
import { editingScreen, namesExecute } from "./assess-helpers.js";
import { SELECTION_SCREEN_ID } from "./safe-text.js";

/** The line's start: a view has one at most. */
export const MODE = "MODE change";

/** The mode line for this view, or undefined when the screen is not in change mode or the view cannot tell. */
export function modeLine(view: string, writesOff: boolean): string | undefined {
  const lines = view.split("\n");
  // SAP GUI and Web GUI screens; Fiori says its drafts itself (DRAFT), Web Dynpro has no system toolbar.
  if (!(lines[0] ?? "").startsWith("TRANSACTION ")) return undefined;
  const main: string[] = [];
  let window = "";
  for (const l of lines.slice(1)) {
    if (l.startsWith(MODE)) return undefined;
    const w = /^WINDOW (\S+)/.exec(l);
    if (w) window = w[1] ?? "";
    else if (window === "wnd[0]" && !l.startsWith(" ")) main.push(l);
  }
  // The system toolbar: one line in the compact view ("tbar[0]  toolbar  Save {btn[11]} (Ctrl+S), ..."; greyed-out
  // buttons left out), a line per button in the full one.
  const bar = main.find((l) => /^(?:wnd\[0\]\/)?tbar\[0\] {2}toolbar {2}/.test(l));
  const buttons = main.filter((l) => /^wnd\[0\]\/tbar\[0\]\/btn\[\d+\] {2}button {2}/.test(l));
  const greyed = (l: string) => /\(greyed out\b/.test(l);
  // Save that keeps a variant ("Save as Variant", "Als Variante sichern": SE16N, a report) saves no data.
  const variant = (t: string) => /variant/i.test(t);
  const inBar = bar && /(?:^|, |toolbar {2})([^{,]*?) \{(?:wnd\[0\]\/)?(?:tbar\[0\]\/)?btn\[11\]\}(?! \(greyed out)/.exec(bar);
  const save = (!!inBar && !variant(inBar[1] ?? "")) || buttons.some((l) => l.startsWith("wnd[0]/tbar[0]/btn[11]  ") && !greyed(l) && !variant(l));
  // A classic list (a report's output, program SAPMSSY0): its Save keeps the list.
  if (main.some((l) => /^(?:wnd\[0\]\/)?usr {2}list {2}/.test(l)) || /\bPROGRAM SAPMSSY0\b/.test(lines[0] ?? "")) return undefined;
  // SE16N names its F8 "Online": it runs the selection.
  const named = (name: string | undefined) => namesExecute(name) || /^online(?:\s*\(F8\))?$/i.test(name?.trim() ?? "");
  const runs = main.some((l) => {
    const m = /^(?:wnd\[0\]\/)?(?:tbar\[1\]\/)?btn\[8\] {2}button {2}(.*)$/.exec(l);
    if (m) return named((m[1] ?? "").split("  ")[0]);
    // The compact view's lines of buttons behind the toolbar's "More" or ">>", and of greyed-out ones (view/compact.ts):
    // "behind "More": Execute {btn[8]} (F8), ...", a name with its tooltip as "Execute: Execute (F8) {btn[8]}" too.
    if (!/^(?:behind "More"|behind ">>"|greyed out \(SAP does not offer these now\)): /.test(l)) return false;
    const f8 = /(?:: |, )([^{,]*?) \{(?:wnd\[0\]\/)?(?:tbar\[1\]\/)?btn\[8\]\}/.exec(l);
    return !!f8 && (f8[1] ?? "").split(": ").some((t) => named(t));
  });
  const selection = main.some((l) => SELECTION_SCREEN_ID.test(l.split("  ")[0] ?? ""));
  if (!editingScreen({ toolbar: !!bar || buttons.length > 0, save, selection: selection || runs })) return undefined;
  return writesOff ? `${MODE}  (writes are off: Save is left for the user)` : MODE;
}

/** The view with its mode line under the header (and the NUMBERS line), when it has one. */
export function withMode(view: string, writesOff: boolean): string {
  const line = modeLine(view, writesOff);
  if (!line) return view;
  const lines = view.split("\n");
  const at = lines[1]?.startsWith("NUMBERS ") ? 2 : 1;
  lines.splice(at, 0, line);
  return lines.join("\n");
}
