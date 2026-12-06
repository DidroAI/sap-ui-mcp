/**
 * The judge of the Web Dynpro surface: what an action on a screen just read
 * may do (read, navigate or commit). Pure: no Chrome.
 *
 * The action's id is found on the screen (view.ts `wdaFind`) and the answer
 * names it whole (`resolved`), so the action runs on the control judged. A
 * greyed-out control is refused before it is judged: a click on it does
 * nothing. Presses go through the rule table of risk.ts; the other actions:
 *
 *   set, check, combo   unsaved input (navigate); in a value help or search, read
 *   select              a tab, a radio button, a row: navigate; a wizard's last step, a value help's row on an
 *                       initial screen not for display (SAP TM opens what it picks): commit
 *   tree, scroll, f4    read; a tree's select, navigate
 *
 * Keys: a key a button is bound to (its hotkey, "Ctrl+E") is a press of that
 * button. Tab, the arrows, the page keys and F4 read; Escape closes a popup
 * or a list (navigate); Ctrl+S saves. Enter and Space land on the focused
 * control: a press of a button or link, Enter in a field runs the app's
 * action for it (read only in a value help or a search), Space ticks or
 * selects. Delete and Backspace edit a field and nothing else. A key with no
 * known place to land is a commit, "so what it does is unknown".
 */
import { WDA_NAME } from "../core/action.js";
import { type Action, ActionError, type Assessment } from "../core/types.js";
import { commitWord } from "../core/words.js";
import { keyOf } from "../fiori/risk.js";
import type { WdaControl, WdaPage, WdaWindow } from "./page.js";
import { assessPress, initialScreenForDisplay, initialScreenNotForDisplay, isValueHelp, SEARCH_SID, type WdaContext } from "./risk.js";
import { wdaFind } from "./view.js";

export interface WdaJudgeContext extends WdaContext {
  /** The DOM ids of the focused element and the elements around it, the innermost first: where a key lands. */
  focus?: string[] | undefined;
}

/** Actions of other surfaces: they do not run here (the act says what does), so nothing is sent. */
const ELSEWHERE = new Set(["okcode", "grid", "toolbar", "focus"]);

export const OPEN_HELP_WDA = 'open takes a Web Dynpro application by its name, e.g. {"do":"open","app":"/ZNS/ZAPP"}, and its configuration as "config"; never an address or parameters.';

/**
 * Opening an application in the tab, at its first screen (driver.ts `wdaOpen`): what the app had that is not saved is
 * dropped, as /n drops it in SAP GUI. Only a name: the address is built from it, with no parameters of the agent's.
 */
function assessOpen(action: Action): Assessment {
  const app = typeof action.app === "string" ? action.app.trim() : "";
  if (!WDA_NAME.test(app)) throw new ActionError(OPEN_HELP_WDA);
  if (action.config !== undefined && (typeof action.config !== "string" || !WDA_NAME.test(action.config.trim()))) throw new ActionError(OPEN_HELP_WDA);
  return { risk: "navigate", reason: `open ${app.toUpperCase()} at its first screen` };
}

const MODIFIERS: Record<string, string> = { ctrl: "Control", control: "Control", strg: "Control", shift: "Shift", umsch: "Shift", umschalt: "Shift", alt: "Alt" };
const NAMED: Record<string, string> = { enter: "Enter", return: "Enter", esc: "Escape", escape: "Escape", space: "Space", tab: "Tab", delete: "Delete", del: "Delete", entf: "Delete", backspace: "Backspace", insert: "Insert", home: "Home", end: "End", pageup: "PageUp", pagedown: "PageDown" };

/**
 * A hotkey as Playwright presses it ("Ctrl+E", "CTRL_SHIFT_F5", "Strg+e", "F8" -> "Control+e", "Control+Shift+F5",
 * "F8"); undefined when it is not one: a hotkey is a function key or has Ctrl or Alt.
 */
export function hotkeyPress(raw: unknown): string | undefined {
  const parts = String(raw ?? "")
    .trim()
    .split(/\s*[+_]\s*/)
    .filter(Boolean);
  if (!parts.length) return undefined;
  const mods = new Set<string>();
  for (const m of parts.slice(0, -1)) {
    const x = MODIFIERS[m.toLowerCase()];
    if (!x) return undefined;
    mods.add(x);
  }
  const last = parts.at(-1) as string;
  const fkey = /^f([1-9]|1[0-9]|2[0-4])$/i.test(last);
  if (!fkey && !mods.has("Control") && !mods.has("Alt")) return undefined;
  const key = fkey ? last.toUpperCase() : /^[a-z0-9]$/i.test(last) ? last.toLowerCase() : NAMED[last.toLowerCase()];
  if (!key) return undefined;
  return [...["Control", "Alt", "Shift"].filter((m) => mods.has(m)), key].join("+");
}

const windowOf = (page: WdaPage, c: WdaControl): WdaWindow => page.windows.find((w) => w.controls.includes(c)) ?? (page.windows[0] as WdaWindow);
const unknown = (what: string): Assessment => ({ risk: "commit", reason: `${what}, so what it does is unknown` });
const greyed = (c: WdaControl) => c.states.includes("greyed out");

/** The control a key lands on: the innermost of the focused element and those around it that the screen has. */
function focused(page: WdaPage | undefined, focus: string[] | undefined): { c: WdaControl; win: WdaWindow } | undefined {
  if (!page || !focus?.length) return undefined;
  for (const dom of focus)
    for (const w of [...page.windows].reverse()) {
      const c = w.controls.find((x) => x.dom === dom);
      if (c) return { c, win: w };
    }
  return undefined;
}

/** The control a hotkey is bound to ("Ctrl+E" on Edit), on the top window first. */
function boundTo(page: WdaPage | undefined, press: string): { c: WdaControl; win: WdaWindow } | undefined {
  if (!page) return undefined;
  const want = press.toLowerCase();
  for (const w of [...page.windows].reverse())
    for (const c of w.controls) if ((c.kind === "button" || c.kind === "link") && c.states.some((s) => hotkeyPress(s)?.toLowerCase() === want)) return { c, win: w };
  return undefined;
}

function assessKey(action: Action, page: WdaPage | undefined, ctx: WdaJudgeContext): Assessment {
  const raw = action.key ?? action.value;
  const k = keyOf(action);
  const hot = hotkeyPress(raw);
  const name = k?.press ?? hot ?? JSON.stringify(raw ?? "");
  // A key a button is bound to presses it, wherever the focus is.
  const bound = boundTo(page, hot ?? k?.press ?? "");
  if (bound) {
    const a = assessPress(bound.c, bound.win, page as WdaPage, ctx);
    return { risk: a.risk, reason: `key ${name} presses ${a.reason}`, ...(a.closes ? { closes: true } : {}) };
  }
  if (!k) return unknown(`key ${name} has no button on this screen`);
  switch (k.name) {
    case "control+s":
      return { risk: "commit", reason: `key ${k.press} saves` };
    case "control+enter":
      return { risk: "commit", reason: `key ${k.press} may run the screen's main function` };
    case "tab":
    case "shift+tab":
    case "arrowdown":
    case "arrowup":
    case "arrowleft":
    case "arrowright":
    case "pageup":
    case "pagedown":
    case "home":
    case "end":
      return { risk: "read", reason: `key ${k.press}` };
    case "f4":
      return { risk: "read", reason: `key ${k.press}: value help` };
    case "escape":
    case "esc":
      return { risk: "navigate", reason: `key ${k.press}: closes the popup or list on top` };
    case "back":
      return { risk: "read", reason: `key ${k.press} does not work in a Web Dynpro app` };
  }
  const at = focused(page, ctx.focus);
  if (!at) return unknown(`key ${k.press}: the focus is on no control this server reads`);
  const { c, win } = at;
  const on = `${c.kind} "${c.label}"`;
  const searches = isValueHelp(win) || SEARCH_SID.test(c.sid);
  if (k.name === "enter" || k.name === "space") {
    if (c.kind === "button" || c.kind === "link") {
      const a = assessPress(c, win, page as WdaPage, ctx);
      return { risk: a.risk, reason: `key ${k.press} presses ${a.reason}`, ...(a.closes ? { closes: true } : {}) };
    }
    if (k.name === "space" && ["checkbox", "radio", "tabs", "table", "tree", "field", "dropdown"].includes(c.kind)) return { risk: "navigate", reason: `key ${k.press} in ${on}` };
    if (k.name === "enter" && (c.kind === "field" || c.kind === "dropdown")) {
      // "Save Search As" of a search area: Enter there may save, whatever area it is in.
      if (commitWord(c.label)) return { risk: "commit", reason: `key ${k.press} in ${on}: its label says it writes` };
      if (searches) return { risk: "read", reason: `key ${k.press} in ${on}: searches` };
      if (win.name === "main" && initialScreenForDisplay(page as WdaPage, ctx)) return { risk: "navigate", reason: `key ${k.press} in ${on}: opens the object from the initial screen, for display` };
      return unknown(`key ${k.press} in ${on} runs the app's action for the field`);
    }
    return unknown(`key ${k.press} in ${on}`);
  }
  if (k.name === "delete" || k.name === "backspace") {
    if ((c.kind === "field" || c.kind === "dropdown") && c.states.includes("edit")) return { risk: "navigate", reason: `key ${k.press} in ${on}` };
    return { risk: "commit", reason: `key ${k.press} outside a field may delete what is selected` };
  }
  return unknown(`key ${k.press}`);
}

/** The tab or step an action names, as the act finds it (controls.ts `pick`): the same name, else the first that starts with it. */
function pickOption(options: string[], name: string): number {
  const norm = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
  const w = norm(name);
  if (!w) return -1;
  const exact = options.findIndex((o) => norm(o) === w);
  return exact >= 0 ? exact : options.findIndex((o) => norm(o).startsWith(w));
}

/**
 * Classifies an action on a Web Dynpro screen just read (`page`; undefined when it could not be read). An action on
 * a control finds it first (an ActionError when the id names none or several, or the control is greyed out) and
 * gives its whole stable id, or its place id, as `resolved`.
 */
export function assessWda(action: Action, page: WdaPage | undefined, ctx: WdaJudgeContext = {}): Assessment {
  if (action.do === "key") return assessKey(action, page, ctx);
  const d = action.do === "click" ? "press" : action.do === "fill" ? "set" : action.do === "double" ? "dblclick" : action.do;
  if (d === "open") return assessOpen(action);
  if (ELSEWHERE.has(d)) return { risk: "read", reason: `"${d}" does not work in a Web Dynpro app` };
  if (!action.id || !page) return unknown(`"${d}" without a control read on the screen`);
  const { c, id, window } = wdaFind(page, String(action.id));
  const win = page.windows.find((w) => w.name === window) ?? windowOf(page, c);
  const resolved = c.sid || id;
  const done = (a: Assessment): Assessment => ({ risk: a.risk, reason: a.reason, ...(a.closes ? { closes: true } : {}), ...(resolved !== action.id ? { resolved } : {}) });
  const on = `${c.kind} "${c.label}"`;
  if (greyed(c) && d !== "scroll") throw new ActionError(`${c.kind} ${id} "${c.label}" is greyed out: SAP does not offer it on this screen now, so nothing was sent. Look at the screen for what is offered, or what has to be filled in first.`);
  const input = isValueHelp(win) || SEARCH_SID.test(c.sid) ? "read" : "navigate";
  switch (c.kind) {
    case "button":
    case "link":
      if (d === "press" || d === "dblclick") return done(assessPress(c, win, page, ctx, typeof action.button === "string" ? action.button : undefined));
      break;
    case "field":
      if (d === "set") return done({ risk: input, reason: `unsaved input in ${on}` });
      if (d === "f4") return done({ risk: "read", reason: `value help of ${on}` });
      break;
    case "dropdown":
      if (d === "set" || d === "combo") return done({ risk: input, reason: `unsaved input in ${on}` });
      break;
    case "checkbox":
      if (d === "set" || d === "check" || d === "press") return done({ risk: input, reason: `unsaved input in ${on}` });
      break;
    case "radio":
      if (d === "select" || d === "press") return done({ risk: input, reason: `unsaved input in ${on}` });
      break;
    case "tabs":
      if (d === "select" || d === "press") return done({ risk: "navigate", reason: `tab of ${id}` });
      break;
    case "roadmap":
      if (d === "select" || d === "press") {
        // A step after the one on show that is the last: FPM's wizard saves on the way into it.
        const opts = c.options ?? [];
        const to = pickOption(opts, String(action.value ?? action.key ?? ""));
        if (to >= 0 && to === opts.length - 1 && to > (c.selected ?? -1) && opts.length > 1) return done({ risk: "commit", reason: `step "${opts[to]}" of ${id}: the wizard's last step, where FPM saves` });
        return done({ risk: "navigate", reason: `step of ${id}` });
      }
      break;
    case "table":
    case "tree":
      if (d === "scroll") return done({ risk: "read", reason: `scroll ${on}` });
      if (d === "tree") return done(String(action.how ?? "expand").toLowerCase() === "select" ? { risk: "navigate", reason: `select a row of ${on}` } : { risk: "read", reason: `open or close a node of ${on}` });
      if (d === "select" || d === "press") {
        if (isValueHelp(win) && initialScreenNotForDisplay(page, ctx)) return done({ risk: "commit", reason: `a row of ${on}: picked in a value help of an initial screen that is not for display, it may open the object for editing` });
        return done({ risk: "navigate", reason: `select a row of ${on}` });
      }
      break;
  }
  return done(unknown(`"${d}" on ${on}`));
}
