/**
 * One shape for an action, whatever the agent sent.
 *
 * The server normalises an action once, then gives the same object to the
 * guard, to the surface's `assess` and to its `act`. Before this, `assess`
 * and `act` each read the raw input their own way: `{"do":"key","value":11}`
 * was "no key" to one and Save to the other.
 *
 * After `normalizeAction`:
 * - `do` is one of `VERBS` (trimmed, lower case; `fill` and `double`, the
 *   older names, become `set` and `dblclick`);
 * - a `key` action has `key` only (never `value`): an integer 0–99 (an SAP
 *   virtual key), or a key name in one spelling ("Enter", "Shift+Tab",
 *   "Control+s");
 * - an `okcode` action has a trimmed string `value`;
 * - an `open` action has a trimmed string `app`, and its `key`, when given, is one id (a string) or the object's key
 *   properties by name (a frozen object of strings, `openKey`);
 * - no string holds a carriage return or a line feed, except the `value` of
 *   a `set`: a text editor has lines. There a line break is one "\n", and
 *   none stands at either end. A surface types it into a control that has
 *   lines and writes a space in its place into a field that has one
 *   (`oneLine`), never the Enter key: "OR\n/nSE38" must not run a command;
 * - `value` and `key` are a string, a number, a boolean or absent (open's `key` as above).
 * Anything else is refused with an ActionError, and so is a value that holds "[masked]" (mask/mask.ts): the
 * placeholder of a hidden value, never the value.
 */
import { refusePlaceholder } from "../mask/mask.js";
import { type Action, ActionError } from "../core/types.js";

/** Every `do` the server accepts. Each surface supports a subset and says so when it does not. */
/**
 * The name of a Web Dynpro application or configuration: "/SCMTMS/FRE_ORDER", "FPM_TEST_OVP". Letters, digits
 * and "_", in an optional /namespace/: nothing that could add a path or a parameter to the address it opens.
 */
export const WDA_NAME = /^(?:\/[A-Za-z0-9_]{1,20}\/)?[A-Za-z0-9_]{1,40}$/;

/** What a Web Dynpro application's address names (`wdaOfAddress`). */
export interface WdaAddress {
  /** The application as the lists spell it: "/SCMTMS/FRE_ORDER", "S_EPM_FPM_PO" (namespace "sap" has none). */
  app: string;
  config?: string;
  client?: string;
  /** The address's origin, when it was a whole URL. */
  origin?: string;
}

/** The parameters of a Web Dynpro address an open takes: the configuration, the client and the language (the tab's own is used). */
const WDA_PARAMS = new Set(["sap-wd-configid", "sap-client", "sap-language", "sap-ui-language"]);

/**
 * A Web Dynpro application's address as "app" ("https://host/sap/bc/webdynpro/scmtms/fre_order?sap-client=300",
 * "/sap/bc/webdynpro/sap/s_epm_fpm_po"): the application it names, its configuration (sap-wd-configid) and client.
 * Undefined for anything else; `why` for an address with parameters an open does not pass, or names that are not
 * plain (WDA_NAME), since the address is built again from the names only.
 */
export function wdaOfAddress(app: string): WdaAddress | { why: string } | undefined {
  const raw = app.trim();
  if (!/^(?:https?:\/\/[^/?#\s]+)?\/sap\/bc\/webdynpro\//i.test(raw)) return undefined;
  let u: URL;
  try {
    u = new URL(raw, "https://wda.invalid");
  } catch {
    return { why: "the Web Dynpro address does not parse" };
  }
  const m = /^\/sap\/bc\/webdynpro\/([^/;%]+)\/([^/;%]+)\/?$/i.exec(u.pathname);
  const ns = m?.[1] ?? "";
  const name = m?.[2] ?? "";
  const full = ns.toLowerCase() === "sap" ? name.toUpperCase() : `/${ns}/${name}`.toUpperCase();
  const help = m && WDA_NAME.test(full) ? `: open it with {"do":"open","app":"/sap/bc/webdynpro/${ns.toLowerCase()}/${name.toLowerCase()}"}` : "";
  if (!m || !WDA_NAME.test(full) || u.hash) return { why: `that address names no Web Dynpro application by a plain name${help}` };
  const extra = [...u.searchParams.keys()].filter((k) => !WDA_PARAMS.has(k.toLowerCase()));
  if (extra.length) return { why: `open passes no parameters of an address (${extra.slice(0, 3).join(", ")}); the app opens at its first screen${help}` };
  // SAP reads these keys in any case ("SAP-CLIENT"): read them so, and refuse one key given two values.
  const q = new Map<string, string>();
  for (const [k, v] of u.searchParams) {
    const key = k.toLowerCase();
    if (q.has(key) && q.get(key) !== v) return { why: `${key} is given twice, as ${q.get(key)} and ${v}${help}` };
    q.set(key, v);
  }
  const config = q.get("sap-wd-configid");
  if (config !== undefined && !WDA_NAME.test(config)) return { why: `sap-wd-configid is no plain name${help}` };
  const client = q.get("sap-client");
  return { app: full, ...(config ? { config: config.toUpperCase() } : {}), ...(client ? { client } : {}), ...(/^https?:/i.test(raw) ? { origin: u.origin } : {}) };
}

/**
 * A transaction code sent as "app" ("CS03", "se38", "/nSM59", "F-02", "/SCWM/MON"), upper case and without "/n";
 * undefined for anything else: a launchpad intent, a surface's name, a command (/o, /i, the logoffs EX, END, ENDE), words.
 */
export function transactionOf(app: string): string | undefined {
  const code = app.trim().replace(/^\/n(?=[A-Za-z/])/i, "").toUpperCase();
  if (["SAPGUI", "WEBGUI", "GUI", "FIORI", "WEBDYNPRO", "EX", "END", "ENDE"].includes(code)) return undefined;
  return /^(?:[A-Z][A-Z0-9_]{1,19}|[A-Z]{1,3}-[A-Z0-9]{1,4}|\/[A-Z0-9_]{1,10}\/[A-Z0-9_]{1,20})$/.test(code) ? code : undefined;
}

/**
 * A transaction code as SAP writes it, in capitals ("MMBE", "/nMMBE", "F-02"), else undefined: where an app can also
 * be named by its title, a word in lower case ("Stock") is a title, not a transaction.
 */
export function writtenTransactionOf(app: string): string | undefined {
  return /[a-z]/.test(app.trim().replace(/^\/n/i, "")) ? undefined : transactionOf(app);
}

export const OPEN_HELP_WDA = 'open takes a Web Dynpro application by its name, e.g. {"do":"open","app":"/ZNS/ZAPP"}, and its configuration as "config", or its address without other parameters.';

/**
 * The address of a Web Dynpro application on the host of `at`: /sap/bc/webdynpro/<namespace>/<name> ("sap" for an
 * application without a namespace), with the client and language of the tab and the configuration. Built from names
 * only (WDA_NAME): the agent gives no path and no parameter of its own.
 */
export function wdaAppUrl(at: string, app: string, f: { client?: string | undefined; language?: string | undefined; config?: string | undefined }): string {
  const name = app.trim();
  if (!WDA_NAME.test(name) || (f.config !== undefined && !WDA_NAME.test(f.config))) throw new ActionError(OPEN_HELP_WDA);
  const u = new URL(wdaPath(name), new URL(at).origin);
  if (f.client && /^\d{3}$/.test(f.client)) u.searchParams.set("sap-client", f.client);
  if (f.language && /^[A-Za-z0-9]{1,2}$/.test(f.language)) u.searchParams.set("sap-language", f.language.toUpperCase());
  if (f.config) u.searchParams.set("sap-wd-configid", f.config.toUpperCase());
  return u.href;
}

/** The path of a Web Dynpro application (WDA_NAME): /sap/bc/webdynpro/<namespace>/<name>, "sap" for one without a namespace. */
export function wdaPath(name: string): string {
  const m = /^\/([^/]+)\/(.+)$/.exec(name.trim());
  const [ns, short] = m ? [m[1] as string, m[2] as string] : ["sap", name.trim()];
  return `/sap/bc/webdynpro/${ns.toLowerCase()}/${short.toLowerCase()}`;
}

/**
 * A Web Dynpro application's name as written for open ("/SCMTMS/FRE_ORDER", "S_EPM_FPM_PO"), in capitals; else
 * undefined. A name in a /namespace/ or with "_": the shape of an application's name, not of a word or a title
 * ("MMBE", "Stock"). It may be a transaction code too (writtenTransactionOf); a longer one cannot (field test
 * 2026-12-15, SAP-139).
 */
export function writtenWdaNameOf(app: string): string | undefined {
  const name = app.trim();
  return !/[a-z]/.test(name) && WDA_NAME.test(name) && /[_/]/.test(name) ? name : undefined;
}

/**
 * "/S_EPM_FPM_PO": an application's name with one slash in front and no namespace (field test 2026-12-16, SAP-160:
 * taken as an address and refused, 1 call lost). Its name ("S_EPM_FPM_PO"); anything else as written. A name with
 * "_" only, and none that starts with n, o or i: "/nVA03", "/oVA01", "/i" are commands.
 */
export function oneSlashName(app: string): string {
  const s = app.trim();
  const name = /^\/([A-Za-z0-9_]{1,40})$/.exec(s)?.[1];
  return name?.includes("_") && !/^[noi]/i.test(name) ? name : s;
}

/** An open a Web GUI tab runs: a Web Dynpro application's name or address, opened in a new tab (SAP-139). */
export function opensWdaInWebgui(action: { do: string; app?: unknown }): boolean {
  return action.do === "open" && typeof action.app === "string" && (writtenWdaNameOf(action.app) !== undefined || wdaOfAddress(action.app) !== undefined);
}

/** @experimental */
export const VERBS = ["set", "press", "click", "key", "select", "check", "combo", "okcode", "f4", "focus", "dblclick", "tree", "grid", "toolbar", "scroll", "open"] as const;
/** @experimental */
export type Verb = (typeof VERBS)[number];

/**
 * `{"do":"look"}`: not an action. Agents send it inside "actions" for the
 * screen after the step before it (`show`), or alone for the screen; the
 * schema takes it (`STEP_VERBS`) so that it is not refused as unknown.
 */
export const LOOK = "look";
/**
 * `{"do":"readTable",...}`: not an action either, but a run of them (src/mcp/read-table.ts, GitHub #303): the server opens
 * SE16N, sets the filters, runs it and reads the rows, each step judged as an action of its own. Sent alone.
 */
export const READ_TABLE = "readTable";
/** What "do" may say in sap_act's schema: the verbs, look and readTable. */
export const STEP_VERBS = [...VERBS, LOOK, READ_TABLE] as const;

/** Older names that are still accepted, and the verb they mean. */
export const VERB_ALIASES: Readonly<Record<string, Verb>> = { fill: "set", double: "dblclick" };

/**
 * Is this id the command field? "okcd", "wnd[0]/tbar[0]/okcd", with or without a
 * session prefix, and Web GUI's own element, "ToolbarOkCode" or "#ToolbarOkCode".
 */
export function isCommandField(id: unknown): boolean {
  if (typeof id !== "string") return false;
  const s = id.trim().toLowerCase();
  return /(^|[/#])okcd$/.test(s) || /(^|[/#])(toolbar)?okcode$/.test(s);
}

/** A command that leaves for a transaction or a session: "/nFB50", "/oVA03", "/*SE38", "/n". */
const COMMAND = /^\/[nNoO*]/;
/**
 * What an okcode sent in another field than "value" must look like to be taken: a command ("/nVA03", "/n", "/i",
 * "/n/SCWM/MON", "/n*SE38 RS38M-PROGRAMM=Z"). A control's path ("/app/con[0]/ses[0]/wnd[0]/tbar[0]/okcd") is no command.
 */
const COMMAND_LIKE = /^\/[A-Za-z*$]?(\/[A-Za-z0-9_]+\/)?[^\s/[\]]*(\s.*)?$/;

/** Okcodes that were a set on the command field (normalizeAction). */
const FROM_SET = new WeakSet<object>();
/** Okcodes "/nSMEN" that were sent as "/n" (homeOkcode). */
const HOME_AS_N = new WeakSet<object>();
/**
 * What the answer adds to the line of an okcode the server changed: a set on the command field submitted already;
 * "/nSMEN" went as "/n".
 */
export const setAsOkcode = (a: Action): string => {
  const said = [
    FROM_SET.has(a) ? "set on the command field ran as okcode: it submitted, no Enter needed" : "",
    HOME_AS_N.has(a) ? "sent as /n, which goes from a transaction to SAP Easy Access" : "",
  ].filter(Boolean);
  return said.length ? ` (${said.join("; ")})` : "";
};

/** "/nSMEN" as asked, or the "/n" sent for it: SAP Easy Access (guard.ts listRefusal judges it as SMEN). */
export const asksHome = (a: Action): boolean => HOME_AS_N.has(a) || (a.do === "okcode" && /^\/n\s*SMEN$/i.test(String(a.value ?? "").trim()));

/** The screens where "/nSMEN" goes as written: SAP Easy Access, and SAP's start screen (SAPMSYST 0040: S000, or none on S/4). */
const HOME_SCREENS = new Set(["SMEN", "SESSION_MANAGER", "S000"]);
/** The same screens by program, in a view's header: Easy Access (SAPLSMTR_NAVIGATION, SAPMSDYP) and SAPMSYST 0040. */
const HOME_PROGRAMS = /PROGRAM (?:SAPLSMTR_NAVIGATION|SAPMSDYP|SAPMSYST\s+SCREEN 0*40)\b/;

/**
 * The okcode the server sends for "/nSMEN" on a session in `transaction`. Inside a transaction SAP leaves it, then
 * answers "Cannot start transaction SMEN" in a popup that blocks the next action (field test 2026-12-13, SAP GUI and
 * Web GUI, ECC and S/4): "/n" goes back to SAP Easy Access instead. On Easy Access and on the start screen it goes as
 * written: there "/n" leaves Easy Access for the start screen, or does nothing (lab 2026-12-13). Judged as sent.
 */
export function homeOkcode<A extends Action>(a: A, info: { surface: string; transaction?: string | undefined }, view?: string): A {
  if (a.do !== "okcode" || HOME_AS_N.has(a) || !/^\/n\s*SMEN$/i.test(String(a.value ?? "").trim())) return a;
  if (info.surface !== "sapgui" && info.surface !== "webgui") return a;
  const here = (info.transaction ?? "").trim().split(/\s+/)[0]?.toUpperCase() ?? "";
  if (!here || HOME_SCREENS.has(here)) return a;
  // The screen read for the judgement, where there is one: Web GUI can name the transaction its tab was started with
  // ("VA03 (start)") on Easy Access or on the start screen.
  if (view && HOME_PROGRAMS.test(/^TRANSACTION .*$/m.exec(view)?.[0] ?? "")) return a;
  const home = Object.freeze({ ...a, value: "/n" });
  HOME_AS_N.add(home);
  if (FROM_SET.has(a)) FROM_SET.add(home);
  return home;
}

/**
 * An action after `normalizeAction`.
 * @experimental
 */
export interface NormalizedAction extends Action {
  do: Verb;
}

const MODIFIERS: Record<string, string> = { control: "Control", ctrl: "Control", alt: "Alt", shift: "Shift", meta: "Meta", cmd: "Meta", command: "Meta" };
const MODIFIER_ORDER = ["Control", "Alt", "Shift", "Meta"];
const NAMED_KEYS: Record<string, string> = {
  enter: "Enter",
  return: "Enter",
  escape: "Escape",
  esc: "Escape",
  tab: "Tab",
  backspace: "Backspace",
  delete: "Delete",
  del: "Delete",
  insert: "Insert",
  space: "Space",
  home: "Home",
  end: "End",
  pageup: "PageUp",
  pagedown: "PageDown",
  arrowup: "ArrowUp",
  arrowdown: "ArrowDown",
  arrowleft: "ArrowLeft",
  arrowright: "ArrowRight",
  up: "ArrowUp",
  down: "ArrowDown",
  left: "ArrowLeft",
  right: "ArrowRight",
  back: "Back",
};

/**
 * Verbs that act on one control. Without an id a surface would act on
 * whatever control its lookup matches first: a press without id once opened
 * Web GUI's Menu button. So the id is required here, before the guard.
 */
const NEEDS_ID: ReadonlySet<Verb> = new Set(["set", "press", "click", "select", "check", "combo", "f4", "focus", "dblclick", "tree", "grid", "toolbar"]);

const KEY_HELP =
  'key needs "key": an SAP virtual key number from 0 to 99 (0 Enter, 3 Back, 4 F4, 8 F8, 11 Save, 12 Cancel), or a key name (Enter, Back, Execute, Save, Cancel, Exit, Escape, Tab, Shift+Tab, F1 to F24, ArrowDown, PageDown, Home, End, Control+S).';

/** SAP function keys by the name SAP gives them (Astra's review, 2026-11-23): Execute is F8, Cancel F12, Exit Shift+F3. */
const SAP_FUNCTION_KEYS: Record<string, number> = { execute: 8, cancel: 12, save: 11, exit: 15 };

/**
 * The key of a key action: an integer 0–99, or a key name in one spelling.
 * Undefined for anything else.
 */
export function normalizeKey(raw: unknown): number | string | undefined {
  if (typeof raw === "number") return Number.isInteger(raw) && raw >= 0 && raw <= 99 ? raw : undefined;
  if (typeof raw !== "string") return undefined;
  // "Next page (Shift+F11)", as the views print a key after its button's text: the key in the parentheses.
  const printed = /^[^()]*\(([^()]+)\)\s*$/.exec(raw.trim());
  if (printed?.[1] && /[a-z]/i.test(raw.slice(0, raw.indexOf("(")))) return normalizeKey(printed[1]);
  const s = raw.replace(/\s+/g, "");
  if (/^\d{1,2}$/.test(s)) return Number(s);
  const joined = keyOf(s);
  // As Web GUI on macOS writes a key, with spaces: "Cmd Shift F9", "Shift F3".
  return joined ?? (/\S\s+\S/.test(raw.trim()) ? keyOf(raw.trim().replace(/\s*\+\s*|\s+/g, "+")) : undefined);
}

/**
 * A key that is a button's text: two words or more, with letters, and nothing of a key in it (no "+", no function
 * key, no modifier), so that a key written wrong ("Shitf F3") is still refused as one. One space between the words.
 */
export function buttonText(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const words = raw.trim().split(/\s+/);
  if (words.length < 2 || raw.includes("+") || !/\p{L}/u.test(raw)) return undefined;
  if (words.some((w) => /^(f\d{1,2}|shift|ctrl|control|alt|strg|cmd|command|meta|umsch|maj)$/i.test(w))) return undefined;
  return words.join(" ");
}

/** A key name without spaces ("Control+S", "shift+f3", "pagedown") in one spelling; undefined when it is none. */
function keyOf(s: string): number | string | undefined {
  const parts = s.toLowerCase().split("+");
  const base = parts.pop() ?? "";
  const mods = new Set<string>();
  for (const p of parts) {
    // Own keys only: "constructor" and "__proto__" are on every object's prototype.
    const m = Object.hasOwn(MODIFIERS, p) ? MODIFIERS[p] : undefined;
    if (!m) return undefined;
    mods.add(m);
  }
  // SAP's names for its standard function keys: the agent says what it means, the surfaces get the key.
  if (!mods.size && Object.hasOwn(SAP_FUNCTION_KEYS, base)) return SAP_FUNCTION_KEYS[base];
  let key = Object.hasOwn(NAMED_KEYS, base) ? NAMED_KEYS[base] : undefined;
  if (!key) {
    const f = /^f(\d{1,2})$/.exec(base);
    if (f && Number(f[1]) >= 1 && Number(f[1]) <= 24) key = `F${Number(f[1])}`;
    // A letter or a digit is a key only with Control, Alt or Meta (Control+S): alone it would type text.
    else if (/^[a-z0-9]$/.test(base) && (mods.has("Control") || mods.has("Alt") || mods.has("Meta"))) key = base;
  }
  if (!key) return undefined;
  return [...MODIFIER_ORDER.filter((m) => mods.has(m)), key].join("+");
}

/** What `scroll` takes as "to", besides a row number. Fiori's own words (down, up, top, bottom) mean the same. */
const SCROLL_ALIASES: Readonly<Record<string, string>> = { down: "next", up: "prev", top: "first", bottom: "last", previous: "prev", start: "first", end: "last" };
const SCROLL_WORDS = new Set(["next", "prev", "first", "last", "right", "left", "rightmost", "leftmost", ...Object.keys(SCROLL_ALIASES)]);

const stripBreaks = (s: string) => s.replace(/[\r\n]+/g, "");
/** The value of a `set`: each line break one "\n", none at either end. */
const keepLines = (s: string) => s.replace(/\r\n?/g, "\n").replace(/^\n+|\n+$/g, "");

/** What the answer says when a value with line breaks went into a field that has one line. */
export const ONE_LINE_NOTE = "the value had line breaks and this field has one line: each was typed as a space";

/**
 * A value for a field that has one line: each run of line breaks becomes one
 * space. `had` says that there were some, so the answer can say it.
 */
export function oneLine(value: string): { text: string; had: boolean } {
  const text = value.replace(/[\r\n]+/g, " ");
  return { text, had: text !== value };
}
const scalar = (v: unknown) => v === undefined || v === null || typeof v === "string" || typeof v === "number" || typeof v === "boolean";

/**
 * The action in its one shape, or an ActionError that says what is wrong.
 * The result is a new, frozen object: nothing downstream can change what was assessed.
 * @experimental
 */
export function normalizeAction(input: unknown): NormalizedAction {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new ActionError('An action is an object, e.g. {"do":"press","id":"btn[8]"}.');
  const raw = input as Record<string, unknown>;
  if (typeof raw.do !== "string") throw new ActionError('An action needs "do", e.g. {"do":"set","id":"<id from sap_look>","value":"1000"}; an app opens with {"do":"open","app":"#SalesOrder-manage"}.');
  const named = raw.do.trim().toLowerCase();
  // Answered by the server as one action (act-tools.ts act); anywhere else, said how to send it.
  if (named === READ_TABLE.toLowerCase())
    throw new ActionError('readTable runs alone: send it as the one action of sap_act, e.g. {"do":"readTable","table":"T001","where":{"LAND1":"US"}}, not inside "actions".');
  const verb = VERB_ALIASES[named] ?? (VERBS as readonly string[]).find((v) => v === named);
  if (!verb) throw new ActionError(`Unknown action "${stripBreaks(raw.do).slice(0, 40)}". Use one of: ${VERBS.join(", ")}.`);

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (k === "do" || v === undefined) continue;
    if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
    // open's key may name its properties: {"Customer":"USCU_S04"} (openKey reads it).
    if (verb === "open" && k === "key" && v && typeof v === "object" && !Array.isArray(v)) {
      out[k] = v;
      continue;
    }
    // A tree's path: the texts of its nodes from the top, as a list or one text with ">" between them.
    if (k === "path") {
      if (verb !== "tree") throw new ActionError(`"path" names a tree node: use it with {"do":"tree"}, not "${verb}".`);
      out[k] = treePath(v);
      continue;
    }
    if (typeof v === "string") out[k] = verb === "set" && k === "value" ? keepLines(v) : stripBreaks(v);
    else if (scalar(v)) out[k] = v;
    else throw new ActionError(`"${k}" must be a string, a number or a boolean.`);
  }
  for (const k of ["id", "node", "how", "col", "button"]) {
    // An empty "button" names no entry: dropped, so every surface reads the action as the plain press its act runs.
    if (out[k] === null || (k === "button" && typeof out[k] === "string" && !out[k].trim())) delete out[k];
    else if (out[k] !== undefined && typeof out[k] !== "string") {
      // A tree node key or a column may arrive as a number: SAP's are text.
      if (typeof out[k] === "number" && (k === "node" || k === "col" || k === "button")) out[k] = String(out[k]);
      else throw new ActionError(`"${k}" must be a string.`);
    }
  }
  // Habits of agents, taken as meant (bench 2026-12-09: each was refused or did nothing, and cost a turn):
  // - a tab joined to its tab strip with "-" ("tabsTAXI_TABSTRIP_OVERVIEW-tabpT\01") is the tab of that strip:
  //   the view writes the path with "/", and a tab strip's name holds no "-";
  // - open's app sent as "id" ({"do":"open","id":"#Supplier-manage"}): 42 refusals;
  // - okcode's command sent as "key" or "id" ({"do":"okcode","key":"/nFD10N"}): 10 refusals;
  // - "select" with a value on a dropdown ("cmb..." ids, SAP GUI and Web GUI) is "combo": SAP GUI refused it, and
  //   Web GUI selected nothing (VA01 order reason, four turns).
  // - a press's id sent as "button" ({"do":"press","button":"btn[19]"}), with no "id": 9 failed calls in the 0.8.3
  //   release check. With an id, "button" stays an entry of a menu button.
  if ((verb === "press" || verb === "click") && (typeof out.id !== "string" || !out.id.trim()) && typeof out.button === "string") {
    out.id = out.button;
    delete out.button;
  }
  if (typeof out.id === "string") out.id = out.id.replace(/(^|\/)(tabs[A-Za-z0-9_]+)-(tabp(?:[^/]|\/(?![a-z]))+)$/, "$1$2/$3");
  if (verb === "open" && (typeof out.app !== "string" || !out.app.trim()) && typeof out.id === "string" && out.id.trim()) {
    out.app = out.id;
    delete out.id;
  }
  if (verb === "okcode" && (typeof out.value !== "string" || !out.value.trim())) {
    const sent = [out.key, out.id].find((x): x is string => typeof x === "string" && COMMAND_LIKE.test(x.trim()));
    if (sent !== undefined) {
      out.value = sent;
      delete out.key;
      if (out.id === sent) delete out.id;
    }
  }
  const doing: Verb = verb === "select" && typeof out.id === "string" && /(^|\/)cmb[A-Z0-9_]/.test(out.id) && (typeof out.value === "string" || typeof out.value === "number") ? "combo" : (verb as Verb);
  if (verb === "tree" && out.path !== undefined) {
    if (out.node !== undefined) throw new ActionError('tree takes "node" or "path", not both: "path" names the node by the texts from the top down to it.');
    // A path is walked down: every node on it is expanded, the last one too unless "how" or an item ("col") says otherwise.
    if (out.col === undefined || out.col === "") out.how ??= "expand";
  }
  // A tree without an id is the screen's only tree: the server names it before the guard judges the action (act-engine.ts judge).
  if (NEEDS_ID.has(verb as Verb) && !(verb === "tree" && (out.node !== undefined || out.path !== undefined)) && (typeof out.id !== "string" || !out.id.trim()))
    throw new ActionError(`${verb} needs "id": the id of a control from sap_look, e.g. {"do":"${verb}","id":"btn[8]"}.`);
  if (out.row !== undefined && out.row !== null && !(typeof out.row === "number" && Number.isInteger(out.row) && out.row >= 0))
    throw new ActionError('"row" must be a whole number, 0 or more.');

  // "set" on the command field with a command (/nFB50, /oVA03, /*SE38) means that command: it is the okcode the
  // guard judges (transaction lists, function codes), never typed text (bench FIN-01, FIN-02: refused, 1 turn each).
  // A batch's Enter right after it does not run (batch.ts): the okcode submits.
  if (verb === "set" && isCommandField(out.id) && typeof out.value === "string" && !/\n/.test(out.value) && COMMAND.test(out.value.trim())) {
    refusePlaceholder(out);
    const okcode = Object.freeze({ do: "okcode", value: out.value.trim() }) as NormalizedAction;
    FROM_SET.add(okcode);
    return okcode;
  }

  if (verb === "scroll" && out.to !== undefined && out.to !== null) {
    // A row counted from 0, or a direction.
    const to = typeof out.to === "string" && /^\d+$/.test(out.to.trim()) ? Number(out.to.trim()) : typeof out.to === "string" ? out.to.trim().toLowerCase() : out.to;
    if (!(typeof to === "number" && Number.isInteger(to) && to >= 0) && !(typeof to === "string" && SCROLL_WORDS.has(to)))
      throw new ActionError('scroll "to" is a row number counted from 0, or "next", "prev", "first" or "last"; sideways (a table control\'s columns) "right", "left", "rightmost" or "leftmost".');
    out.to = SCROLL_ALIASES[String(to)] ?? to;
  }

  if (verb === "key") {
    const raw = out.key ?? out.value;
    const key = normalizeKey(raw);
    // A button's text as the key ("Post Goods Issue", bench M5): kept, and SAP GUI and Web GUI press the one button of
    // the window in front that has it, judged as that press. Elsewhere it is no key, and refused as one.
    const label = key === undefined ? buttonText(raw) : undefined;
    if (key === undefined && label === undefined) throw new ActionError(KEY_HELP);
    out.key = key ?? label;
    delete out.value;
  }
  if (verb === "open") {
    // A Fiori launchpad app by its intent, or a Web Dynpro application by its name; each surface checks its shape (never a URL).
    if (typeof out.app !== "string" || !out.app.trim())
      throw new ActionError('open needs "app": the intent of a Fiori launchpad app ({"do":"open","app":"#SalesOrder-manage"}) or, in a Web Dynpro tab, the application ({"do":"open","app":"/ZNS/ZAPP"}).');
    out.app = oneSlashName(out.app);
    // A Fiori page's address as the answer wrote it with a part left out ("…": draft keys of an item, a draft's short
    // guid, a cut end; surfaces/fiori/page/look.ts): it opens nothing, or another page (SAP-256: SAP's "The requested data was not
    // found", read by the agent as "no such object").
    // An app's title or a name with "…" is no address (no "#", no "&/"): the title search answers it (review of #346).
    const written = (out.app as string).trim();
    const intent = /^#?([A-Za-z0-9_]+-[A-Za-z0-9_]+)/.exec(written)?.[1];
    if (intent && written.includes("…") && (written.startsWith("#") || written.includes("&/"))) {
      throw new ActionError(`open: this address has "…" where the answer left part of it out, so it opens nothing. Open the object by its key ({"do":"open","app":"#${intent}","key":"..."}) or from the app's list.`);
    }
    if (out.config !== undefined && (typeof out.config !== "string" || !WDA_NAME.test(out.config.trim())))
      throw new ActionError('open\'s "config" is the name of a Web Dynpro application configuration, e.g. "/ZNS/ZAPP_CFG".');
    if (typeof out.config === "string") out.config = out.config.trim();
    if (out.key === null) delete out.key;
    if (out.key !== undefined) {
      if (/&\//.test(out.app as string))
        throw new ActionError('open\'s "key" goes with an app alone, e.g. {"do":"open","app":"#Customer-manage","key":"USCU_S04"}: not with an address that has its own "&/" route.');
      out.key = openKey(out.key);
    }
  }
  if (verb === "okcode") {
    if (typeof out.value !== "string" || !out.value.trim()) throw new ActionError('okcode needs "value", a string, e.g. {"do":"okcode","value":"/nVA03"}.');
    out.value = out.value.trim();
  }
  refusePlaceholder(out);
  return Object.freeze({ ...out, do: doing }) as NormalizedAction;
}

/**
 * An okcode that names no command: no "value", "key" or "id", or only blank ones ({"do":"okcode","id":"","key":""},
 * the first call of 4 SAP GUI runs of the M5 field test, each with a look after it). normalizeAction refuses it; a
 * batch in which only looks follow it sends nothing for it (batch.ts parseBatch).
 */
export function emptyOkcode(raw: unknown): boolean {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const r = raw as Record<string, unknown>;
  if (typeof r.do !== "string" || r.do.trim().toLowerCase() !== "okcode") return false;
  const blank = (v: unknown) => v === undefined || v === null || (typeof v === "string" && !v.trim());
  return Object.entries(r).every(([k, v]) => k === "do" || (["value", "key", "id"].includes(k) && blank(v)));
}

const PATH_HELP = 'tree "path" lists the texts of the nodes from the top down to the one meant, e.g. ["Sales and Distribution","Sales","Sales Documents"] (or one text: "Sales and Distribution > Sales").';

/**
 * A tree's path as one text, its node texts joined by " > ", each without line
 * breaks and trimmed: an action stays a record of plain values (actionText,
 * the ledger, recordings). `pathSteps` splits it again.
 */
function treePath(v: unknown): string {
  const steps = Array.isArray(v) ? v : typeof v === "string" ? v.split(">") : undefined;
  if (!steps || !steps.length || steps.length > 20 || steps.some((x) => typeof x !== "string" && typeof x !== "number")) throw new ActionError(PATH_HELP);
  const clean = steps.map((x) => stripBreaks(String(x)).replace(/\s+/g, " ").trim());
  if (clean.some((x) => !x || x.includes(">") || x.length > 200)) throw new ActionError(PATH_HELP);
  return clean.join(" > ");
}

/** The node texts of a tree action's "path" (normalizeAction keeps it as one text). */
export function pathSteps(path: unknown): string[] {
  return typeof path === "string" && path ? path.split(" > ") : [];
}

const OPEN_KEY_HELP = 'open\'s "key" is the object\'s id ("USCU_S04"), or its key properties: "SupplierInvoice=5100000383,FiscalYear=2019" or {"SupplierInvoice":"5100000383","FiscalYear":"2019"}.';
const KEY_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,59}$/;

/**
 * open's key as one id (a string) or its properties by name (frozen, values as strings). "A=1,B=2" names them;
 * any other text is the id. Names are OData property names; values hold no line break and at most 120 characters.
 */
export function openKey(key: unknown): string | Readonly<Record<string, string>> {
  const value = (v: unknown): string => {
    if (typeof v !== "string" && typeof v !== "number" && typeof v !== "boolean") throw new ActionError(OPEN_KEY_HELP);
    const t = stripBreaks(String(v)).trim();
    // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it refuses
    if (!t || t.length > 120 || /[\u0000-\u001f]/.test(t)) throw new ActionError(OPEN_KEY_HELP);
    return t;
  };
  if (typeof key === "string" && /^\s*[A-Za-z_][A-Za-z0-9_]*\s*=[^=,]*(?:,\s*[A-Za-z_][A-Za-z0-9_]*\s*=[^=,]*)*$/.test(key))
    return openKey(Object.fromEntries(key.split(",").map((p) => [p.slice(0, p.indexOf("=")).trim(), p.slice(p.indexOf("=") + 1).trim()])));
  if (key && typeof key === "object" && !Array.isArray(key)) {
    const entries = Object.entries(key);
    if (!entries.length || entries.length > 8 || entries.some(([k]) => !KEY_NAME.test(k) || k === "__proto__" || k === "constructor" || k === "prototype")) throw new ActionError(OPEN_KEY_HELP);
    return Object.freeze(Object.fromEntries(entries.map(([k, v]) => [k, value(v)])));
  }
  return value(key);
}

/** A stable text of a normalised action, to compare two of them and to show the user. */
export function actionText(a: Action): string {
  const keys = Object.keys(a)
    .filter((k) => k !== "do" && a[k] !== undefined)
    .sort();
  return JSON.stringify({ do: a.do, ...Object.fromEntries(keys.map((k) => [k, a[k]])) });
}

/**
 * What to do instead when a table's rows have no selector (SAP GUI and Web GUI): SAP takes a row of such a table by a
 * double-click on one of its cells, or by the cursor on it and the window's Choose. Field test 2026-12-15 (the IMG's
 * "Select Activity" popup, 3 runs): the hint pointed to a checkbox the table does not have.
 */
export const NO_ROW_SELECTOR =
  'To choose a row of such a table, double-click one of its cells ({"do":"dblclick","id":"<cell id of that row>"}), or put the cursor on it ({"do":"focus"}) and press the window\'s Choose button.';

/**
 * A cell named by its own id, whose row counts on the screen, with a "row" that counts in the whole table and names
 * another row (#236: {"do":"select","id":"radRCTMS-SEL01[0,0]","row":10} selected row 0 and said nothing). A field,
 * checkbox, radio button, dropdown or label is acted on in that row (SAP GUI and Web GUI): the guard judges those by
 * their kind, the same in every row of a column. A button is judged by its own text, which may differ from row to row,
 * so it is refused with what to do instead.
 */
export const cellRowRefusal = (cell: string, kind: string, table: string, at: number, row: number): string =>
  `${cell} is in row ${at} of ${table} (a cell id counts rows on the screen), and "row" ${row} names another row. Nothing was done: a ${kind} is not acted on in another row by this id, as it may do something else there. Scroll the table ({"do":"scroll","id":"${table}","to":${row}}), then use that row's cell id as the view shows it.`;

/** A cell named by its own id with a "col" that names another column. */
export const cellColRefusal = (cell: string, col: unknown, n: number, at: number): string =>
  `"col" ${JSON.stringify(col)} is column ${n}, and ${cell} is a cell of column ${at}. Nothing was done: name the cell meant by its own id, without "col".`;

/** What the answer adds when the action went to the cell of "row" instead of the row its id named. */
export const cellRowNote = (row: number, table: string, at: number, scrolled: string): string => ` (row ${row} of ${table}, as "row" says: the cell id named row ${at})${scrolled}`;

/** Kinds of table cells acted on in the row "row" names: the guard judges them by kind (cellRowRefusal). */
export const CELL_ROW_KINDS: ReadonlySet<string> = new Set(["field", "checkbox", "radio", "dropdown", "label"]);

/**
 * Verbs that act on the cell "row" names (cellRow, cellRowIn). Any other verb with a cell id and a "row" (a key, an
 * okcode, a toolbar, a scroll) ignores "row" as before #236: a scroll first would change the screen the guard judged.
 */
export const CELL_ROW_VERBS = /^(set|check|focus|f4|dblclick|grid|select|press|click|combo)$/;

/**
 * A refusal or failure of the action on the cell of "row" (cellRow, cellRowIn), with what was done before it: the
 * row it was, and the scroll, which moved the rows under the cell ids of the agent's last look.
 */
export function cellRowFailed(e: unknown, row: number, table: string, at: number, scrolled: string): unknown {
  if (!(e instanceof ActionError)) return e;
  const moved = scrolled ? ` ${table} was scrolled to row ${row} first${scrolled}: the cell ids of the last look now name other rows, so look again before the next action.` : "";
  return new ActionError(`${e.message} (This was row ${row} of ${table}, as "row" says: the cell id named row ${at}.)${moved}`);
}
