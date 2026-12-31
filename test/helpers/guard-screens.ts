/**
 * Synthetic screens for the guard's tests, and the verdict on an action there with SAP_WRITE=off. SAP GUI scripting's
 * facts are judged by src/surfaces/sapgui/assess.ts, Web GUI's view text by src/surfaces/webgui/assess.ts, then decided by
 * src/guard/guard.ts. Synthetic: no SAP data.
 *
 * Three ways the tests write a screen and read a verdict, each kept as the tests wrote it:
 * - btn (text, then tooltip), field, label, win, screen; com and web give [risk, runs]: RUNS or REFUSED.
 * - rateGui and rateWeb give the assessment (a Web GUI view as one string); guiRuns and webRuns whether it runs.
 * - tipButton (tooltip, then text), SYSTEM_TOOLBAR and mainScreen build a main window; riskOf and webRisk give the risk.
 * And a Web GUI screen that only displays with its menus (displayView, topMenus, menuAt), judged by judgeMenu.
 */
import { normalizeAction } from "../../src/guard/action.js";
import { decide, policyFromEnv } from "../../src/guard/guard.js";
import type { Action, Assessment, Risk } from "../../src/core/types.js";
import { assess } from "../../src/surfaces/sapgui/assess.js";
import type { Control, Screen } from "../../src/surfaces/sapgui/facts.js";
import { resolve } from "../../src/surfaces/sapgui/resolve.js";
import { assessAction as webAssess } from "../../src/surfaces/webgui/assess.js";
import type { MenuEntry } from "../../src/surfaces/webgui/page/menus.js";

export const off = policyFromEnv({ SAP_WRITE: "off" });
export const on = policyFromEnv({ SAP_WRITE: "on" });

// ---- SAP GUI scripting's facts and Web GUI's view; the verdict as [risk, runs] ------------------------------------

export const name = (id: string) => id.slice(id.lastIndexOf("/") + 1);
export const btn = (id: string, text: string, tip = "", changeable = true): Control => ({ id, type: "GuiButton", name: name(id), text, tip, changeable });
export const field = (id: string, text = "", changeable = true): Control => ({ id, type: "GuiCTextField", name: name(id), text, tip: "", changeable });
export const label = (id: string, text: string): Control => ({ id, type: "GuiLabel", name: name(id), text, tip: "", changeable: false });
export const win = (id: string, title: string, controls: Control[]) => ({ id, title, controls: [{ id, type: id === "wnd[0]" ? "GuiMainWindow" : "GuiModalWindow", name: id, text: title, tip: "", changeable: false }, ...controls] });
export const screen = (o: Partial<Screen> & Pick<Screen, "windows">): Screen => ({ transaction: "", program: "", screen: "100", language: "EN", activeWindow: o.windows.at(-1)?.id ?? "wnd[0]", ...o });

/** SAP GUI (scripting): the assessment and whether it runs with writes off. */
export function com(s: Screen, raw: Action): [string, boolean] {
  const a = normalizeAction(raw);
  const r = assess(s, a, a.id ? resolve(s, a.id) : undefined);
  return [r.risk, decide(off, a, r).run];
}
/** Web GUI: the assessment of an action on a view's lines. */
export function webRated(view: string[], raw: Action, language = "EN"): Assessment {
  return webAssess(normalizeAction(raw), view.join("\n"), [], { language });
}
/** Web GUI: the assessment and whether it runs with writes off. */
export function web(view: string[], raw: Action, language = "EN"): [string, boolean] {
  const a = normalizeAction(raw);
  const r = webRated(view, raw, language);
  return [r.risk, decide(off, a, r).run];
}
export const RUNS: [string, boolean] = ["navigate", true];
export const REFUSED: [string, boolean] = ["commit", false];
export const press = (id: string): Action => ({ do: "press", id });
export const enter: Action = { do: "key", key: "Enter" };

/** A Web GUI screen: its header, its system toolbar (Back, and Save when `save`), then the lines given. */
export const webScreen = (tcode: string, program: string, title: string, lines: string[], save = false): string[] => [
  `TRANSACTION ${tcode}  PROGRAM ${program}  SCREEN 100  SYSTEM S4H (300)  USER U`,
  `WINDOW wnd[0]  "${title}"`,
  "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
  ...(save ? ["wnd[0]/tbar[0]/btn[11]  button  Save (Ctrl+S)"] : []),
  ...lines,
];

// ---- the assessment, and whether it runs with writes off; a Web GUI view as one string ------------------------------

export const lines = (...l: string[]) => l.join("\n");
export const rateGui = (s: Screen, action: Action): Assessment => {
  const a = normalizeAction(action);
  return assess(s, a, a.id ? resolve(s, a.id) : undefined);
};
export const guiRuns = (s: Screen, action: Action) => decide(off, normalizeAction(action), rateGui(s, action)).run;
export const rateWeb = (view: string, action: Action, language = "EN"): Assessment => webAssess(normalizeAction(action), view, [], { language });
export const webRuns = (view: string, action: Action) => decide(off, normalizeAction(action), rateWeb(view, action)).run;

/** A refusal's text with writes off ("" when it runs). */
export const refusedOff = (a: Assessment, action: Action = { do: "press", id: "x" }): string => {
  const v = decide(off, normalizeAction(action), a);
  return !v.run && "refused" in v ? v.refused : "";
};

// ---- a main window as the SAP GUI host gives it (greyed out is changeable: false); the risk only --------------------

export const tipButton = (id: string, tip: string, text = "", changeable = true): Control => ({ id, type: "GuiButton", name: id.slice(id.lastIndexOf("/") + 1), text, tip, changeable });
export const SYSTEM_TOOLBAR = (saveOn = false): Control[] => [
  { id: "wnd[0]/tbar[0]/okcd", type: "GuiOkCodeField", name: "okcd" },
  tipButton("wnd[0]/tbar[0]/btn[0]", "Enter   (Enter)"),
  tipButton("wnd[0]/tbar[0]/btn[11]", "Save   (Ctrl+S)", "", saveOn),
  tipButton("wnd[0]/tbar[0]/btn[3]", "Back   (F3)"),
];
export function mainScreen(transaction: string, title: string, controls: Control[], more: Partial<Screen> = {}): Screen {
  return { transaction, program: "SAPLX", screen: "0100", language: "EN", activeWindow: "wnd[0]", windows: [{ id: "wnd[0]", title, controls: [{ id: "wnd[0]", type: "GuiMainWindow", name: "wnd[0]", text: title, tip: "", changeable: false }, ...controls] }], ...more };
}
export const riskOf = (s: Screen, action: Action): Risk => assess(s, action, action.id ? resolve(s, action.id) : undefined).risk;
export const webRisk = (action: Action, view: string): Risk => webAssess(action, view, [], { language: "EN" }).risk;

// ---- Web GUI menus on a screen that only displays --------------------------------------------------------------------

export const runsOff = (action: Action, a: Assessment) => decide(off, action, a).run;

/** A Web GUI screen that only displays: title, system toolbar without Save, the transaction's menus and System, Help. */
export function displayView(tcode: string, program: string, title: string, tops: string[], buttons: string[] = []): string {
  return [
    `TRANSACTION ${tcode}  PROGRAM ${program}  SCREEN 100  SYSTEM XYZ (100) host`,
    `WINDOW wnd[0]  "${title}"`,
    "wnd[0]/tbar[0]/okcd  command-field",
    "wnd[0]/tbar[0]/btn[0]  button  Enter (Enter)",
    "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
    ...buttons,
    `wnd[0]/mbar  menubar  ${[...tops, "System", "Help"].map((t, i) => `${t} {menu[${i}]}`).join(", ")}`,
  ].join("\n");
}
/** The menu bar's entries: the transaction's menus, then System and Help. */
export const topMenus = (names: string[]): MenuEntry[] => [...names, "System", "Help"].map((text, i) => ({ sid: `wnd[0]/mbar/menu[${i}]`, text, key: "" }));
/** A menu entry below the menu bar. */
export const menuAt = (sid: string, text: string, key = ""): MenuEntry => ({ sid: `wnd[0]/mbar/${sid}`, text, key });
/** A menu entry chosen on the view: its assessment, and whether it runs with writes off and on. */
export function judgeMenu(view: string, menus: MenuEntry[], sid: string) {
  const action = normalizeAction({ do: "select", id: `wnd[0]/mbar/${sid}` });
  const a = webAssess(action, view, menus, { language: "EN" });
  return { a, off: runsOff(action, a), on: decide(on, action, a).run };
}
