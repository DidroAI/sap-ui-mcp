/**
 * What pressing a button, a link or a menu entry of a Web Dynpro screen may
 * do to the system: read, navigate or commit. Pure: no Chrome.
 *
 * The rule is a table (RULES): the first row that matches decides, and it
 * fails closed: what no row says is safe is a commit, "not known to be safe".
 * It reads what the page reader found (page.ts): the stable id (FPM gives
 * its framework functions fixed names; an app's own toolbar ids,
 * `fpm_ca_toolbar_element_id_2`, mean nothing and are never trusted), the
 * text, the design (emphasized, accept, reject), the window (a popup, a value
 * help), and the page's language for the safe words of guard/words.ts.
 *
 * In order:
 * - words that write (Save, Delete, Create...), Edit (it takes a lock other
 *   users see, and some apps save a draft on it), the functions of transport
 *   planning and charges (Carrier Selection, Optimizer, Schedule, Assign,
 *   Calculate Charges...), and words that act (Copy, Print, Execute): commit,
 *   wherever they are;
 * - the page footer's main toolbar (Save) and an app's activation functions:
 *   commit, but for a button that declines (Cancel, Close);
 * - in a popup: No, Cancel, Close decline it (navigate; a popover's too, as
 *   they close it and send nothing of it); in a value help everything else
 *   reads; the only button of a popup that informs (no input in it; not a
 *   popover, whose one button may be its app's function) agrees to nothing; Yes, OK, Continue and an emphasized button agree to what the
 *   popup asks: commit;
 * - FPM's own functions by their stable id: Go and search, expand and
 *   collapse all, help, settings, export (their menus' entries by their text:
 *   an export to a file reads), the wizard's Previous; its Next (also
 *   a "Next" by text by a roadmap) and the initial screen's Continue only where
 *   they do not finish or edit; the Web Dynpro ALV's (SALV_WD_TABLE) Open
 *   Settings and Export menu, by their stable id too, and the Export of its
 *   Export As dialog (SALV_WD_EXPORT_AS_UI): it downloads the file;
 * - an emphasized, accept or reject button: commit;
 * - a link that shows a value ("4711000050") opens it; a button that opens
 *   its menu only opens it (its entries are judged when pressed), but not a
 *   split button: its main part runs its own action;
 * - a safe word (Display, Search, Refresh, Back, Help...) in a language the
 *   word table covers: navigate.
 */
import { VALUE_TEXT, yesText } from "../../guard/assess-helpers.js";
import { actsIn, safeTexts, withoutShortcut } from "../../guard/safe-text.js";
import { type Assessment, ActionError, type Risk } from "../../core/types.js";
import { asksLogoff, commitBesides, commitWord, displayTitle, dropsSave, endsLogon, languageCovered, logoffAnswerWrites, removesViewCriterion, safeWord } from "../../guard/words.js";
import type { WdaControl, WdaPage, WdaWindow } from "./page.js";
import { closesView } from "../../guard/closes-view.js";

/** What the judge knows of the page beyond the control: the logon language ("EN"), the application, the main window's title. */
export interface WdaContext {
  language?: string | undefined;
  app?: string | undefined;
  title?: string | undefined;
}

/** One press: of a button or link, or of an entry of a button's menu (`entry`, its text). */
export interface WdaPress {
  c: WdaControl;
  /** The window the control is in. */
  win: WdaWindow;
  page: WdaPage;
  /** The text pressed: the control's label, or the menu entry's. */
  text: string;
  /** A menu entry of `c`. */
  entry?: boolean;
  ctx: WdaContext;
}

export interface WdaRule {
  name: string;
  risk: Risk;
  hint?: string;
  when: (p: WdaPress) => boolean;
}

/** The last segment of a stable id that is not a number: "fpm_ca_footer_toolbar_main_element_id_1", "fiori_go". */
export function sidTail(sid: string): string {
  const parts = sid.toLowerCase().split(/[.:]/).filter(Boolean);
  for (let i = parts.length - 1; i >= 0; i--) if (!/^\d+$/.test(parts[i] as string)) return parts[i] as string;
  return "";
}

/** A value help of Web Dynpro (elementary search help, OVS): known by the stable ids of its parts. */
const VALUE_HELP_SID = /(?:^|[._:])wdr_f4_|(?:^|[._:])wdr_ovs|(?:^|[._:])salv_wd_f4/;
/** Is this window a value help popup? */
export const isValueHelp = (w: WdaWindow) => w.name !== "main" && w.controls.some((c) => VALUE_HELP_SID.test(c.sid));
/** A search or selection area (FPM search, select options, a POWL query): Enter in its fields searches. */
export const SEARCH_SID = /(?:^|[._:])(?:wd_select_options|fpm_search_uibb|powl|wdr_select_options)/;

/** The page footer's main toolbar of an FPM page (Save, Cancel...), and an application's activation functions (Save of an OIF). */
const FOOTER_MAIN = /^fpm_ca_footer_toolbar_main_/;
const ACTIVATION = /^(?:fpm_ca_toolbar_activation_.*|.*_cfg_activation_functions_\d+)$/;

/**
 * FPM's own functions by the last segment of their stable id, the same in every app and language. Whole segments:
 * "my_fiori_go" and "btn_fpm_search_x" are not.
 */
const READ_IDS = /^(?:fiori_go|btn_fpm_search|tb_header_fpm_search_\w*_exposed_btn_fpm_search_[0-9a-f]+|fpm_expand_all|fpm_collapse_all|bt_call_help|btnc_fpm_export_new|fpm_ca_header_toolbar_standard_function_help)$/;
const NAVIGATE_IDS = /^(?:fpm_perso|fiori_hide|fiori_max_nr_results|fiori_lnk_saved_searches|page_header_expand_collapse|fpm_ca_header_toolbar_standard_function_personalize|previous_step_cp)$/;
/** The Web Dynpro ALV's (SALV_WD_TABLE) Open Settings: it opens ALV's settings dialog, whose Save and OK are judged there. */
const ALV_SETTINGS = /^salv_wd_settings$/;
/** The wizard's Next (GAF), and the initial screen's Continue (OVP, OIF): judged with the page. */
const NEXT_STEP = /^next_step_cp$/;
const LEAVE_INITIAL = /^fpm_ca_footer_toolbar_init_fpm_leave_initial_screen_\d+$/;
/** Any button of an initial screen's footer (the TM cockpit's Continue, `..._initialscreen_aid_start_planning`): the page is an initial screen. */
const INITIAL_FOOTER = /^fpm_ca_footer_toolbar_init(?:ialscreen)?_/;
/** An app's own button of an initial screen's footer, not FPM's Continue: which of them Enter runs is not known. */
const APP_INITIAL = /^fpm_ca_footer_toolbar_init(?:ialscreen)?_(?!fpm_leave_initial_screen_\d+$)/;
/** FPM's search buttons: a search area with one of its own searches on Enter. */
export const SEARCH_BUTTON = /^(?:fiori_go|btn_fpm_search|tb_header_fpm_search_\w*_exposed_btn_fpm_search_[0-9a-f]+)$/;

const words = (list: string) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${list})(?![\\p{L}\\p{N}])`, "iu");
/**
 * Edit opens the object for changing: an enqueue lock other users see (a planner is blocked), and some apps save a
 * draft on it. "Display/Change" toggles too.
 */
const EDIT = words("edit|change|bearbeiten|ändern|modifier|traiter|editar|modificar|cambiar");
/**
 * The functions of transport planning and of charges (SAP TM's cockpit and documents): they assign, schedule and
 * calculate on the document, whatever safe word the text also holds ("Carrier Selection").
 */
const PLANNING = words(
  [
    "carrier selection|optimi[sz]\\p{L}*|schedul\\p{L}*|routing|tender\\p{L}*|plan|planning|vsr|fix|fixing|unfix\\p{L}*|un-?assign\\p{L}*|assign\\p{L}*|calculat\\p{L}*|subcontract\\p{L}*|settle\\p{L}*|split|merge|dispatch\\p{L}*",
    "frachtführerauswahl|optimier\\p{L}*|terminier\\p{L}*|planung|planen|fixier\\p{L}*|\\p{L}*zuordn\\p{L}*|berechn\\p{L}*|ausschreib\\p{L}*|abrechn\\p{L}*|aufteilen|zusammenführen",
  ].join("|"),
);
/**
 * The export menu of a list, FPM's and the Web Dynpro ALV's (SALV_WD_TABLE), and its entries that export the list to a
 * file: by their text, not by the menu's id.
 */
const EXPORT_MENU = /^(?:btnc_fpm_export_new|salv_wd_export)$/;
const EXPORT_ENTRY = words("export|exportieren|exporter|exportar|spreadsheet|excel|tabellenkalkulation|pdf|csv");
/**
 * The ALV's Export As dialog (component SALV_WD_EXPORT_AS_UI: file name, format, worksheet): its own Export button
 * downloads the file, as the menu's entries do (live, S/4, SAP-214). Only a popup whose every control with an id is of
 * that component, and only the popup's own button (no id) that says Export and nothing more.
 */
const EXPORT_AS_SID = /^salv_wd_export_as_ui\./;
const EXPORT_BUTTON = /^(?:export|exportieren|exporter|exportar)$/iu;
const exportAsExport = (p: WdaPress) => {
  if (p.win.name === "main" || p.entry || p.c.kind !== "button" || p.c.sid || !EXPORT_BUTTON.test(plain(p.text))) return false;
  const ids = p.win.controls.filter((c) => c.sid);
  return ids.length > 0 && ids.every((c) => EXPORT_AS_SID.test(c.sid));
};
/** "Yes", in the languages of the word table (guard/assess-helpers.ts yesText): it agrees to what a popup asks. */
const YES = yesText();

const plain = (s: string) => withoutShortcut(s).replace(/\s+/g, " ").trim();
const meaning = (p: WdaPress) => safeWord(p.ctx.language, plain(p.text));
/** No, Cancel, Back, or a Close of a part of the screen: declines what a popup asks, or leaves without saving. */
const declines = (p: WdaPress) => {
  const m = meaning(p);
  return m === "no" || m === "cancel" || m === "back" || (m === "exit" && closesView(plain(p.text)));
};
/** OK, Continue, Yes: agrees to what a popup says. */
const agrees = (p: WdaPress) => /^ok$/i.test(plain(p.text)) || YES.test(plain(p.text)) || meaning(p) === "enter";
/** Safe words that only move or show, not "Continue"/"OK" (they agree), "Select" (it may apply) or "New Entries". */
const AGREEING = new Set(["enter", "choose or select", "new entries", "open an object"]);
/** As on every surface (guard/safe-text.ts safeTexts): nothing beside the safe word acts or joins another function ("Refresh and Settle"). */
const safeText = (p: WdaPress) => {
  const m = meaning(p);
  if (!m || AGREEING.has(m) || safeTexts(p.ctx.language, p.text) !== true) return false;
  return m !== "exit" || closesView(plain(p.text));
};
const popup = (p: WdaPress) => p.win.name !== "main";
const design = (p: WdaPress) => (p.entry ? undefined : p.c.states.find((s) => s === "emphasized" || s === "accept" || s === "reject"));
const tail = (p: WdaPress) => sidTail(p.c.sid);
/** The buttons of the press's window (its popup's own: Yes, No, Cancel). */
const buttonsOf = (w: WdaWindow) => w.controls.filter((c) => c.kind === "button");
const roadmapsOf = (page: WdaPage) => page.windows.flatMap((w) => w.controls).filter((c) => c.kind === "roadmap");
/**
 * Does Next lead into the wizard's last step? FPM saves on the way in (its confirmation step). Judged with the roadmap
 * of Next's window, else the page's only one; unknown (no roadmap, or several elsewhere): yes.
 */
const finishes = (p: WdaPress) => {
  const all = roadmapsOf(p.page);
  const rm = p.win.controls.find((c) => c.kind === "roadmap") ?? (all.length === 1 ? all[0] : undefined);
  const n = rm?.options?.length ?? 0;
  if (!rm || rm.selected === undefined || n < 2) return true;
  return rm.selected >= n - 2;
};
/** A "Next" by its text on a page with a wizard's roadmap: an app's own wizard button, or FPM's without a stable id. */
const PREVIOUS = /previous|vorig|vorherig|précédent|anterior/i;
const nextByText = (p: WdaPress) => meaning(p) === "next or previous" && !PREVIOUS.test(plain(p.text)) && roadmapsOf(p.page).length > 0;
/** Input a popup holds that its OK may submit: a field, a dropdown, a box, a list not read-only. */
const INPUT_KINDS = new Set(["field", "dropdown", "checkbox", "radio", "table", "tree"]);
const holdsInput = (w: WdaWindow) => w.controls.some((c) => INPUT_KINDS.has(c.kind) && !c.states.includes("read-only"));

/** The main window has a button whose id's last segment matches. */
const mainHas = (page: WdaPage, re: RegExp) => !!page.windows[0]?.controls.some((c) => c.kind === "button" && re.test(sidTail(c.sid)));
/** The main window is an initial screen (OVP, OIF): it has the button that leaves it (Continue), or an app's own footer button of one. */
const onInitialScreen = (page: WdaPage) => mainHas(page, LEAVE_INITIAL) || mainHas(page, INITIAL_FOOTER);

/**
 * An initial screen that is not for display ("Change Freight Order", no title): what leaves it may open the object
 * for editing, with its lock. A value help's row leaves it too: SAP TM opens the object it picks at once.
 */
export const initialScreenNotForDisplay = (page: WdaPage, ctx: WdaContext) => onInitialScreen(page) && !displayTitle(ctx.language, ctx.title);

/**
 * An initial screen of a display app (OVP, OIF): Continue, and Enter in its fields, open the object for display. Only
 * with FPM's own Continue: an app's own initial-screen action (the TM cockpit's Start Planning) is what Enter runs.
 */
export const initialScreenForDisplay = (page: WdaPage, ctx: WdaContext) =>
  mainHas(page, LEAVE_INITIAL) && !mainHas(page, APP_INITIAL) && page.windows.length === 1 && displayTitle(ctx.language, ctx.title);

const DIALOG_HINT = "if you only want it gone, press its Cancel or No, or key Escape";

/**
 * The select options of a search (WD select options 2.0, an FPM search's conditions): a control of the component
 * itself, by the first part of its stable id, not a POWL's worklist, whose buttons act on objects. Not a sid that only
 * runs under the FPM search's usage ("fpm_search_uibb_x.<app>..."): that may be any dialog the search opens (Organize
 * Saved Searches, Personalize), whose OK may keep a setting.
 */
const SELECT_OPTIONS_SID = /^(?:wd_select_options|wdr_select_options|wdr_selopt)\w*\./;
/** Text of a window that may say what its OK does: its title, labels and values (a question, a warning). */
const windowText = (w: WdaWindow) => [w.title, ...w.controls.filter((c) => c.kind !== "button" && c.kind !== "link").flatMap((c) => [c.label, c.value ?? ""])].map(plain).join(" ");
/**
 * OK or Continue of a search's select options (field test 2026-12-15, S_EPM_FPM_PO): "Maximum Number of Results"
 * (its OK by its own id) and "Define Conditions" (a popup whose every control with a stable id is the select options';
 * its OK has none). It takes the conditions or the limit into the search, which runs only with Go; saving a search or
 * a view has buttons of its own ("Save", "Delete"), judged by their words. Nothing in the window may write or act.
 */
const setsSearch = (p: WdaPress) => {
  if (p.entry || p.c.kind !== "button" || !(/^ok$/i.test(plain(p.text)) || meaning(p) === "enter")) return false;
  const ids = p.win.controls.map((c) => c.sid).filter(Boolean);
  const own = SELECT_OPTIONS_SID.test(p.c.sid) || (popup(p) && !p.c.sid && ids.length > 0 && ids.every((sid) => SELECT_OPTIONS_SID.test(sid)));
  if (!own) return false;
  const text = popup(p) ? windowText(p.win) : "";
  return !commitWord(text) && !actsIn(text);
};

/**
 * A control of the select options themselves (SELECT_OPTIONS_SID) that only changes the search's conditions (field test
 * 2026-12-16, S_EPM_FPM_PO, SAP-152): the link "Delete Condition" takes a condition out, "Insert New Condition" puts
 * one in (ADDS_CONDITION), and "Clear" and "Reset" of the Adapt Filters popup empty the conditions or set them back.
 * Nothing runs until Go; saving or deleting a saved search has buttons of its own, which are not the select options'.
 * Whole labels only: any other word ("Delete Condition and Release", "Delete Pricing Condition", "Clear Draft") is
 * judged by the rules below.
 */
const REMOVES_CONDITION = new RegExp(
  `^(?:(?:delete|remove)(?: all)? (?:conditions?|criteri(?:on|a))|(?:bedingung(?:en)?|kriteri(?:um|en)) (?:löschen|entfernen)|(?:supprimer|retirer) (?:la |les |)(?:conditions?|critères?)|(?:eliminar|borrar) (?:la |las |)(?:condici(?:ón|ones)|criterios?))$`,
  "iu",
);
const CLEARS = /^(?:clear|clear all|reset|leeren|alle leeren|zurücksetzen|réinitialiser|restablecer)$/iu;
/**
 * "Insert New Condition", the link beside "Delete Condition": it puts another condition row into the search (release
 * check 0.9.0, S_EPM_FPM_PO's "Define Conditions" popup, SAP-219; in SAP TM's planning search the two links stand on
 * each row). The whole label, as SAP writes it in English: no other language was seen.
 */
const ADDS_CONDITION = /^insert new condition$/iu;
const changesConditions = (p: WdaPress) => {
  if (p.entry || !SELECT_OPTIONS_SID.test(p.c.sid) || (p.c.kind !== "button" && p.c.kind !== "link")) return false;
  const t = plain(p.text).replace(/[\s.…:]+$/u, "");
  return (removesViewCriterion(p.ctx.language, t) && REMOVES_CONDITION.test(t)) || (languageCovered(p.ctx.language) && (CLEARS.test(t) || ADDS_CONDITION.test(t)));
};

/**
 * A value of a value help's list (a key column's link, "Z_RENAME_USERS", "4711", "/SCMTMS/X"): one token of upper-case
 * letters, digits and "_", "/", "-", "." with a digit, "_" or "/" in it. It picks that value into the field: data, not a
 * function, whatever words its parts spell (SAP-192). A word alone ("RELEASE") or text with spaces is judged by its words.
 */
const VALUE_TOKEN = /^(?=[^\s]*[\p{N}_/])[\p{Lu}\p{N}_/.-]+$/u;
const valueHelpValue = (p: WdaPress) => !p.entry && p.c.kind === "link" && isValueHelp(p.win) && VALUE_TOKEN.test(plain(p.text));

/** What a word rule matched, said in the reason as Web GUI says it: the write meant ("approve or reject"), the word that acts ("copy"). */
const wordOf = (rule: string, p: WdaPress): string | undefined => {
  if (rule === "text says it writes") return commitWord(plain(p.text));
  const act = rule === "names a function that acts" ? actsIn(plain(p.text)) : undefined;
  return act ? `"${act}"` : undefined;
};

/** The rules that say a text writes or acts: a menu's own text counts for its entries too. */
const WORD_RULES = new Set(["text says it writes", "opens the object for editing", "function of transport planning or charges", "names a function that acts"]);

export const RULES: WdaRule[] = [
  { name: "changes the search's conditions", risk: "navigate", when: changesConditions },
  // Before the word rules: a value's parts are no words. On an initial screen not for display the pick may open the
  // object for editing: judged by the value help's rules below.
  { name: "value of a value help", risk: "read", when: (p) => valueHelpValue(p) && !initialScreenNotForDisplay(p.page, p.ctx) },
  { name: "picks in a value help of an initial screen not for display, which may open the object for editing", risk: "commit", when: valueHelpValue },
  { name: "text says it writes", risk: "commit", when: (p) => !!commitWord(plain(p.text)) },
  { name: "opens the object for editing", risk: "commit", when: (p) => EDIT.test(plain(p.text)) },
  { name: "function of transport planning or charges", risk: "commit", when: (p) => PLANNING.test(plain(p.text)) },
  { name: "names a function that acts", risk: "commit", when: (p) => !!actsIn(plain(p.text)) },
  { name: "exports the list to a file", risk: "read", when: (p) => !!p.entry && EXPORT_MENU.test(tail(p)) && EXPORT_ENTRY.test(plain(p.text)) },
  { name: "exports the list to a file (the list's Export As dialog)", risk: "read", when: exportAsExport },
  { name: "finalising button of the page's footer", risk: "commit", when: (p) => !p.entry && FOOTER_MAIN.test(tail(p)) && !declines(p) },
  { name: "activation function of the app", risk: "commit", when: (p) => !p.entry && ACTIVATION.test(tail(p)) },
  { name: "declines the popup", risk: "navigate", when: (p) => popup(p) && declines(p) },
  // On an initial screen not for display, a value help's OK, a value link or Enter on them picks a row, which may
  // open the object for editing (with its lock): only its search reads there, the rest commits.
  { name: "value help", risk: "read", when: (p) => isValueHelp(p.win) && !initialScreenNotForDisplay(p.page, p.ctx) },
  { name: "value help's search", risk: "read", when: (p) => isValueHelp(p.win) && !p.entry && (READ_IDS.test(tail(p)) || meaning(p) === "find" || meaning(p) === "go") },
  { name: "picks in a value help of an initial screen not for display, which may open the object for editing", risk: "commit", when: (p) => isValueHelp(p.win) },
  // The id says what opening its menu does, not what the menu's entries do: an entry is judged by its text.
  { name: "FPM function that only reads (id)", risk: "read", when: (p) => !p.entry && READ_IDS.test(tail(p)) },
  { name: "FPM function that only moves or shows (id)", risk: "navigate", when: (p) => !p.entry && NAVIGATE_IDS.test(tail(p)) },
  { name: "opens the settings dialog of the list (id)", risk: "navigate", when: (p) => !p.entry && ALV_SETTINGS.test(tail(p)) },
  { name: "the wizard's step into its last step, where FPM saves", risk: "commit", when: (p) => !p.entry && (NEXT_STEP.test(tail(p)) || nextByText(p)) && finishes(p) },
  { name: "the wizard's next step (id)", risk: "navigate", when: (p) => !p.entry && NEXT_STEP.test(tail(p)) },
  {
    name: "opens the object from the initial screen, for display (id)",
    risk: "navigate",
    when: (p) => !p.entry && LEAVE_INITIAL.test(tail(p)) && displayTitle(p.ctx.language, p.ctx.title),
  },
  { name: "takes conditions or a limit into the search", risk: "navigate", when: (p) => setsSearch(p) },
  { name: "the only button of a popup that informs", risk: "navigate", when: (p) => popup(p) && p.win.kind !== "popover" && !p.entry && buttonsOf(p.win).length === 1 && (agrees(p) || safeText(p)) && !design(p) && !holdsInput(p.win) },
  { name: "agrees to what the popup asks", risk: "commit", hint: DIALOG_HINT, when: (p) => popup(p) && (agrees(p) || !!design(p)) },
  { name: "emphasized, accept or reject button", risk: "commit", when: (p) => !!design(p) },
  { name: "link that shows a value opens it", risk: "navigate", when: (p) => p.c.kind === "link" && !p.entry && VALUE_TEXT.test(plain(p.text)) },
  { name: "button that opens its menu", risk: "navigate", when: (p) => !p.entry && p.c.kind === "button" && p.c.states.includes("menu") && !p.c.states.includes("split") },
  { name: "text says it does not write", risk: "navigate", when: (p) => safeText(p) },
  { name: "button of a popup that is not known to be safe", risk: "commit", hint: DIALOG_HINT, when: (p) => popup(p) },
];

/** The question of a popup when it asks whether to log off: its title and its texts, buttons and links aside. */
export function logoffAsked(w: WdaWindow): string | undefined {
  const lines = [w.title, ...w.controls.filter((c) => c.kind !== "button" && c.kind !== "link").map((c) => plain(c.label))];
  const whole = lines.join(" ").replace(/\s+/g, " ").trim();
  return asksLogoff(...lines, whole) ? whole : undefined;
}

const label = (p: WdaPress) => `${p.entry ? "menu entry" : p.c.kind} "${p.text}"`;

function firstRule(p: WdaPress): { rule: string; risk: Risk; reason: string } {
  for (const r of RULES)
    if (r.when(p)) {
      const w = wordOf(r.name, p);
      return { rule: r.name, risk: r.risk, reason: `${label(p)}: ${r.name}${w ? ` (${w})` : ""}${r.hint ? ` (${r.hint})` : ""}` };
    }
  return { rule: "default", risk: "commit", reason: `${label(p)} is not known to be safe` };
}

/**
 * A press of a button or link, or (with `entry`) of an entry of its menu: the entry by its text, and the menu's own
 * text when that writes or acts ("Schedule" > "Display Schedule"). Log Off ends the logon (its own rule in the guard); one that also writes ("Save and Log Off") is refused.
 */
export function assessPress(c: WdaControl, win: WdaWindow, page: WdaPage, ctx: WdaContext, entry?: string): Assessment & { rule: string } {
  const p: WdaPress = { c, win, page, text: entry ?? c.label, ctx, ...(entry !== undefined ? { entry: true } : {}) };
  if (endsLogon(plain(p.text))) {
    // Log Off runs under its own rule (SAP_ALLOW_LOGOFF), whatever SAP_WRITE says: never one that also writes.
    const writes = commitBesides(["log off"], plain(p.text), ...(entry !== undefined ? [plain(c.label)] : []));
    if (writes)
      throw new ActionError(`Nothing was done: ${label(p)} would ${writes} and log off at once, and the server lets writing and logging off run only as separate steps. Save on its own first (if writes are allowed), then log off.`);
    return { risk: "commit", reason: `${label(p)}: ends the logon`, closes: true, rule: "ends the logon" };
  }
  // A popup that asks to log off, whatever its title ("Voulez-vous vous déconnecter ?"): every answer but No, Cancel,
  // Back ends the logon (guard/words.ts asksLogoff, every surface's rule); one that also saves is refused.
  const off = popup(p) && entry === undefined ? logoffAsked(win) : undefined;
  if (off) {
    const on = `${label(p)} on the popup "${off.slice(0, 80)}"`;
    const ends = { risk: "commit" as const, reason: `${on}: ends the logon`, closes: true, rule: "ends the logon" };
    // No, "Don't Save" or "Discard" to "Save the changes before you log off?" logs off without saving.
    const drops = dropsSave(plain(p.text)) || (declines(p) && meaning(p) === "no");
    if (drops && (!declines(p) || commitBesides(["log off", "confirm"], off))) return ends;
    if (!declines(p)) {
      const writes = logoffAnswerWrites(plain(p.text), off);
      if (writes)
        throw new ActionError(`Nothing was done: ${on} would ${writes} and log off at once, and the server lets writing and logging off run only as separate steps. Save on its own first (if writes are allowed), then log off; on a popup, Cancel leaves it.`);
      return ends;
    }
  }
  if (entry !== undefined) {
    const parent = firstRule({ ...p, text: c.label, entry: false });
    if (parent.risk === "commit" && WORD_RULES.has(parent.rule)) return { ...parent, reason: `${parent.reason} (the menu of "${entry}")` };
    // An entry that names only its object ("Check" > "Capacity"): read with its menu's text, "Check Capacity". Not under
    // FPM's own menus (Help, Settings, Export): their names are no verb for an entry's object. Nor a menu named only as a
    // group, "Other Functions", "Weitere Funktionen": its safe word ("other") would excuse any entry under it (SAP-182).
    // Nor under an export menu (the ALV's salv_wd_export too): "Export Forward" would read as an export of the list.
    const own = firstRule(p);
    const menu = sidTail(c.sid);
    if (own.rule !== "default" || !c.label || READ_IDS.test(menu) || NAVIGATE_IDS.test(menu) || EXPORT_MENU.test(menu)) return own;
    if (safeWord(p.ctx.language, plain(c.label)) === "another object or more entries") return own;
    const both = firstRule({ ...p, text: `${c.label} ${entry}` });
    return both.risk === "commit" ? own : { ...both, reason: `menu entry "${c.label} > ${entry}": ${both.rule}` };
  }
  return firstRule(p);
}
