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
 *   tree, scroll, f4    read; a tree's select is a select
 *   on a dropdown       f4, and select with an entry, are its combo (dropdownAsCombo)
 *
 * Keys: a key a button is bound to (its hotkey, "Ctrl+E") is a press of that
 * button. Tab, the arrows, the page keys and F4 read; Escape closes a popup
 * or a list (navigate); Ctrl+S saves. Enter and Space land on the focused
 * control: a press of a button or link, Enter in a field runs the app's
 * action for it (read only in a value help, or a search area with its own
 * Go), Space ticks or selects. Delete and Backspace edit a field and nothing else. A key with no
 * known place to land is a commit, "so what it does is unknown": so is Enter
 * or Space on a button or link the screen does not read (in a table's cell,
 * a split button's part), whatever control holds it. In a value help's list
 * on an initial screen not for display, Space and the moving keys may pick a
 * row: commit.
 */
import { OPEN_HELP_WDA, WDA_NAME, wdaOfAddress } from "../../guard/action.js";
import { type Action, ActionError, type Assessment } from "../../core/types.js";
import { ending } from "../../guard/assess-helpers.js";
import { commitWord, logoffAnswerWrites } from "../../guard/words.js";
import type { WdaControl, WdaPage, WdaWindow } from "./page.js";
import { assessPress, logoffAsked, initialScreenForDisplay, initialScreenNotForDisplay, isValueHelp, SEARCH_BUTTON, SEARCH_SID, sidTail, type WdaContext } from "./risk.js";
import { wdaFind } from "./view.js";
import { keyOf } from "../../core/web-keys.js";

export interface WdaJudgeContext extends WdaContext {
  /** The DOM ids of the focused element and the elements around it, the innermost first: where a key lands. */
  focus?: string[] | undefined;
  /**
   * The focused element itself is a button, a link or a menu entry (driver.ts `focusChain`): Enter and Space press it.
   * Unknown (undefined) counts as one, when the focus is not on a read control's own element.
   */
  focusPress?: boolean | undefined;
  /**
   * A frame the Fiori driver hands in (a Web Dynpro app in the launchpad): a key the reader does not place on a
   * control it read (no button bound to it, the focus on none, the screen not read) is judged as the launchpad judges
   * a key in a frame it does not read: all but Tab and Shift+Tab commit.
   */
  unreadFloor?: boolean | undefined;
}

/** Actions of other surfaces: they do not run here (the act says what does), so nothing is sent. */
const ELSEWHERE = new Set(["okcode", "grid", "toolbar", "focus"]);

export { OPEN_HELP_WDA } from "../../guard/action.js";

/**
 * Opening an application in the tab, at its first screen (driver.ts `wdaOpen`): what the app had that is not saved is
 * dropped, as /n drops it in SAP GUI. Only a name: the address is built from it, with no parameters of the agent's.
 */
function assessOpen(action: Action): Assessment {
  const sent = typeof action.app === "string" ? action.app.trim() : "";
  // The app's address, as the browser shows it: the application it names (wdaOfAddress), opened as by its name.
  const address = wdaOfAddress(sent);
  if (address && "why" in address) throw new ActionError(`open ${sent.slice(0, 120)}: ${address.why}. Nothing was opened.`);
  if (address && address.config && action.config !== undefined) throw new ActionError(OPEN_HELP_WDA);
  const app = address ? address.app : sent;
  if (!WDA_NAME.test(app)) throw new ActionError(OPEN_HELP_WDA);
  if (action.config !== undefined && (typeof action.config !== "string" || !WDA_NAME.test(action.config.trim()))) throw new ActionError(OPEN_HELP_WDA);
  if (action.key !== undefined) throw new ActionError('open\'s "key" opens an object of a Fiori launchpad app; a Web Dynpro app opens at its first screen: open it without "key".');
  return { risk: "navigate", reason: `open ${app.toUpperCase()} at its first screen`, ...(address ? { app: sent } : {}) };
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

/** The menu entry a press names ("button"); undefined for a plain press. The act opens a menu on the same test. */
export const menuEntry = (action: Action): string | undefined => (typeof action.button === "string" && action.button.trim() ? action.button : undefined);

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

/** The controls a hotkey is bound to ("Ctrl+E" on Edit), in the top window that has any. */
function boundTo(page: WdaPage | undefined, press: string): { c: WdaControl; win: WdaWindow }[] {
  if (!page) return [];
  const want = press.toLowerCase();
  for (const w of [...page.windows].reverse()) {
    const cs = w.controls.filter((c) => (c.kind === "button" || c.kind === "link") && c.states.some((s) => hotkeyPress(s)?.toLowerCase() === want));
    if (cs.length) return cs.map((c) => ({ c, win: w }));
  }
  return [];
}

const RANK = { read: 0, navigate: 1, commit: 2 } as const;

/**
 * The search area a field's stable id is in: its view's path, up to the view ("wd_select_options_20./scmtms/pln.
 * fpm_search_uibb_..sel_opts:v_select_options"), not the component's name, which every select-options area shares.
 * "" when the field is in no search area.
 */
export function areaOf(sid: string): string {
  if (!SEARCH_SID.test(sid)) return "";
  const view = sid.lastIndexOf(":");
  const end = view < 0 ? -1 : sid.indexOf(".", view);
  return end < 0 ? "" : sid.slice(0, end);
}
/**
 * Enter in this field searches: in a value help, or in a search area with a search button of its own (Go, in the same
 * view). A search area without one (the TM cockpit's selection) runs the screen's action on Enter: what its Continue does.
 */
function searches(c: WdaControl, win: WdaWindow): boolean {
  if (isValueHelp(win)) return true;
  const area = areaOf(c.sid);
  return !!area && win.controls.some((b) => b.kind === "button" && !greyed(b) && SEARCH_BUTTON.test(sidTail(b.sid)) && b.sid.startsWith(`${area}.`));
}

/** Keys that move in a list: in a value help's list they may move its lead selection, which picks the row. */
const MOVES = new Set(["space", "arrowdown", "arrowup", "pageup", "pagedown", "home", "end"]);

/** Keys that give no answer to a popup: they move, read or close it. */
const NO_ANSWER = new Set(["tab", "shift+tab", "arrowdown", "arrowup", "arrowleft", "arrowright", "pageup", "pagedown", "home", "end", "f4", "f1", "escape", "esc", "back"]);

function assessKey(action: Action, page: WdaPage | undefined, ctx: WdaJudgeContext): Assessment {
  const raw = action.key ?? action.value;
  const k = keyOf(action);
  const hot = hotkeyPress(raw);
  const name = k?.press ?? hot ?? JSON.stringify(raw ?? "");
  // A key a button is bound to presses it, wherever the focus is. Bound to several: which one Web Dynpro presses is
  // not known, so the worst of them.
  const bound = boundTo(page, hot ?? k?.press ?? "")
    .map((b) => assessPress(b.c, b.win, page as WdaPage, ctx))
    .sort((a, b) => RANK[b.risk] - RANK[a.risk]);
  if (bound[0]) {
    const a = bound[0];
    return { risk: a.risk, reason: `key ${name} presses ${a.reason}${bound.length > 1 ? ` (bound to ${bound.length} buttons)` : ""}`, ...(a.closes ? { closes: true } : {}) };
  }
  // A popup that asks to log off: a key that moves, asks for help or closes it is no answer; any other may be one, and
  // which one is not known: it ends the logon, and is refused when the question may also save.
  const top = page?.windows.filter((w) => w.name !== "main").at(-1);
  const off = top ? logoffAsked(top) : undefined;
  const onAnswer = (k?.name === "enter" || k?.name === "space") && ["button", "link"].includes(focused(page, ctx.focus)?.c.kind ?? "");
  if (off && !onAnswer && !NO_ANSWER.has(k?.name ?? "")) return ending(`key ${name} on the popup "${off.slice(0, 80)}"`, logoffAnswerWrites(undefined, off));
  if (!k) return unknown(`key ${name} has no button on this screen`);
  const at = focused(page, ctx.focus);
  if (ctx.unreadFloor && !at && k.name !== "tab" && k.name !== "shift+tab")
    return unknown(`key ${k.press}: the focus is on no control this server reads`);
  if (at && MOVES.has(k.name) && (at.c.kind === "table" || at.c.kind === "tree") && isValueHelp(at.win) && initialScreenNotForDisplay(page as WdaPage, ctx))
    return { risk: "commit", reason: `key ${k.press} in the value help's list of an initial screen that is not for display: it may pick a row, which may open the object for editing` };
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
  if (!at) return unknown(`key ${k.press}: the focus is on no control this server reads`);
  const { c, win } = at;
  const on = `${c.kind} "${c.label}"`;
  if (k.name === "enter" || k.name === "space") {
    if (c.kind === "button" || c.kind === "link") {
      const a = assessPress(c, win, page as WdaPage, ctx);
      return { risk: a.risk, reason: `key ${k.press} presses ${a.reason}`, ...(a.closes ? { closes: true } : {}) };
    }
    // The focus is on an element inside the control that is a button or link of its own (a cell's, a split button's):
    // the key presses that, which was never read.
    if (ctx.focus?.[0] !== c.dom && ctx.focusPress !== false) return unknown(`key ${k.press} on a button or link in ${on} this server does not read`);
    if (k.name === "space" && ["checkbox", "radio", "tabs", "table", "tree", "field", "dropdown"].includes(c.kind)) return { risk: "navigate", reason: `key ${k.press} in ${on}` };
    if (k.name === "enter" && (c.kind === "field" || c.kind === "dropdown")) {
      // "Save Search As" of a search area: Enter there may save, whatever area it is in.
      if (commitWord(c.label)) return { risk: "commit", reason: `key ${k.press} in ${on}: its label says it writes` };
      if (searches(c, win)) return { risk: "read", reason: `key ${k.press} in ${on}: searches` };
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
 * f4, and select with an entry ("value" or "key"), on a dropdown: its combo, with that entry (none for f4: the combo
 * lists the entries). The judge and the act both take the action so (assessWda, act.ts wdaActOn): it is judged as the
 * combo it runs as. Any other action is returned as it is. MDG inbox field test: f4 and select on the "Show" dropdown
 * were refused as "what it does is unknown", and the set that followed with the same entry ran.
 */
export function dropdownAsCombo(action: Action, page: WdaPage | undefined): Action {
  if ((action.do !== "f4" && action.do !== "select") || !page || typeof action.id !== "string" || !action.id.trim()) return action;
  const entry = action.value ?? action.key;
  if (action.do === "select" && (entry == null || String(entry).trim() === "")) return action;
  let kind = "";
  try {
    kind = wdaFind(page, action.id).c.kind;
  } catch {
    return action;
  }
  if (kind !== "dropdown") return action;
  const { value: _v, key: _k, ...rest } = action;
  return { ...rest, do: "combo", ...(entry != null && String(entry).trim() !== "" ? { key: entry } : {}) };
}

/**
 * Classifies an action on a Web Dynpro screen just read (`page`; undefined when it could not be read). An action on
 * a control finds it first (an ActionError when the id names none or several, or the control is greyed out) and
 * gives its whole stable id, or its place id, as `resolved`.
 */
export function assessWda(sent: Action, page: WdaPage | undefined, ctx: WdaJudgeContext = {}): Assessment {
  if (sent.do === "key") return assessKey(sent, page, ctx);
  const action = dropdownAsCombo(sent, page);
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
      if (d === "press" || d === "dblclick") return done(assessPress(c, win, page, ctx, menuEntry(action)));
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
      if (d === "tree" && String(action.how ?? "expand").toLowerCase() !== "select") return done({ risk: "read", reason: `open or close a node of ${on}` });
      // A tree's select clicks the same row selector as select.
      if (d === "select" || d === "press" || d === "tree") {
        if (isValueHelp(win) && initialScreenNotForDisplay(page, ctx)) return done({ risk: "commit", reason: `a row of ${on}: picked in a value help of an initial screen that is not for display, it may open the object for editing` });
        return done({ risk: "navigate", reason: `select a row of ${on}` });
      }
      break;
  }
  return done(unknown(`"${d}" on ${on}`));
}
