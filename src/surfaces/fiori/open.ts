/** What an `open` names, and what its answer says when the app did not come up. */
import { WDA_NAME } from "../../guard/action.js";
import { type Action, ActionError, ObjectNotShown } from "../../core/types.js";
import { startGuiTcodes } from "../../guard/guard.js";
import { type AddressObject, type DeepLink, otherObject, ui5Landed } from "./deeplink.js";
import { intentOf, keyText } from "./risk.js";
import { type CurrentApp } from "./page/shell.js";
import type { LaunchpadApp } from "./page/apps.js";

/** "config" in a launchpad tab: a Web Dynpro configuration, opened with that app's address. */
export const CONFIG_HELP = 'open\'s "config" is a Web Dynpro app\'s configuration: in a launchpad tab send it with the app\'s address, e.g. {"do":"open","app":"/sap/bc/webdynpro/sap/<app>","config":"<config>"}. Nothing was opened.';
export const OPEN_HELP = 'open takes the intent of a launchpad app, e.g. {"do":"open","app":"#SalesOrder-manage"} (parameters allowed: "#SalesOrder-display?SalesOrder=4711"), or a Web Dynpro app\'s address ("/sap/bc/webdynpro/sap/<app>"); never a URL of anything else: the tab stays on its launchpad.';

/** The launchpad's home page, as an intent. */
export const HOME_INTENT = "#Shell-home";

/**
 * The launchpad intent an okcode means in a Fiori tab, or undefined. Agents
 * send SAP GUI's command for an app: "#Material-transferStock",
 * "/nPurchaseOrder-manage", "/n#PurchaseOrder-manage" (42 refusals in one
 * benchmark), and "/n" for "leave to the start", which here is the home page.
 */
export function fioriIntentOfOkcode(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const v = value.trim();
  // "/n", and "/nSMEN" (SAP Easy Access): the start, which here is the home page.
  if (/^\/n(?:\s*SMEN)?$/i.test(v)) return HOME_INTENT;
  const m = /^(?:\/n\s*)?(#?[A-Za-z0-9_]+-[A-Za-z0-9_].*)$/i.exec(v);
  if (!m || !(v.startsWith("#") || /^\/n/i.test(v))) return undefined;
  return intentOf(m[1]);
}

/** What SAP's browser dialog says for a Shell-startGUI code that is no transaction ("Invalid transaction code X ... (rc=1)"). */
export const NO_TRANSACTION = /invalid transaction|transaction .*(?:does not exist|failed)|\(rc=1\)/i;

/**
 * The names SAP said are no transaction ("Invalid transaction code"), by launchpad (origin and client): a second open of
 * such a name goes to its Web Dynpro application at once. Started as a transaction again, from an app, it left the
 * launchpad opening no app at all (0.8.2 release check, Fable OE-wda-tm-fo-compare).
 */
export const NO_TCODE = new Map<string, Set<string>>();

/** "#PurchaseOrder-manage?x=1&/route": "purchaseorder-manage", the app an address starts. */
const intentPart = (hash: string): string => {
  let h = hash;
  try {
    h = decodeURIComponent(hash);
  } catch {
    /* as it is */
  }
  return h.replace(/^#/, "").split(/[?&]/)[0]!.toLowerCase();
};

/** The launchpad's own pages, which its shell reports as its home page (homePage: true, S/4 lab 2026-12-18). */
const LAUNCHPAD_PAGE = /^#(Shell-(home|appfinder)|Launchpad-(openFLPPage|openWorkPage))\b/i;

/** Web Dynpro actions that put input in the app (assessWda: "unsaved input"). */
export const WDA_INPUT = new Set(["set", "fill", "check", "combo", "select"]);

/**
 * The launchpad has not opened `app`: its address is the app's, and it shows its home page, or still the app it
 * showed `before` (the same component, another app's address). An address it does not keep (a dialog sent it back)
 * is not this; nor an address of the app shown (a route of it), nor a Web GUI or Web Dynpro start (no component).
 */
export function notOpened(app: string, before: CurrentApp, after: CurrentApp): boolean {
  const hash = app.startsWith("#") ? app : `#${app}`;
  // The launchpad's own pages, which it reports as its home page: a spaces page or a work page is open when shown.
  if (LAUNCHPAD_PAGE.test(hash)) return false;
  let same = after.hash === hash;
  try {
    same ||= decodeURIComponent(after.hash) === decodeURIComponent(hash);
  } catch {
    /* compared as written */
  }
  if (!same) return false;
  if (after.home) return true;
  return !!after.component && after.component === before.component && intentPart(before.hash) !== intentPart(hash);
}

/** The way out when the launchpad opens no app. */
export const STUCK = (app: string): string =>
  `When the launchpad opens no app at all (an open answers "has not opened"), only a reload of the tab ends it: ask the user to reload the tab, then open ${app.slice(0, 120)} again. Unsaved input in the tab is lost by a reload.`;

/**
 * A page that shows nothing: every part of the view is a bare "PAGE <title> (<address>)" line (0.8.2 release check,
 * FIN-04: "PAGE  (#Supplier-manageLineItems)" while the app stayed blank for 90 s). Not the launchpad's own pages,
 * nor its home page at an app's address, which the PAGE line already names.
 */
export function blankPageNote(parts: string[]): string | undefined {
  if (!parts.length) return undefined;
  for (const p of parts) {
    const t = p.replace(/\s+$/, "");
    if (t.includes("\n") || !/^PAGE /.test(t)) return undefined;
    if (/\((#Shell-home|#Shell-appfinder|#Launchpad-|#Shell-home, the launchpad home: )/i.test(t) || /\(\)$/.test(t)) return undefined;
  }
  return "NOTE the page shows nothing yet: the app may still be loading, or it did not load. Look again in a few seconds; if it stays empty, ask the user to reload the tab.";
}

/** The open without its key: a Web Dynpro application opened by its name opens at its first screen (wdaKeyNote). */
export const withoutKey = (action: Action): Action => {
  const { key: _k, ...rest } = action;
  return rest as Action;
};

/** What an answer says of a key given with the name of a Web Dynpro application, which opens at its first screen. */
export const wdaKeyNote = (action: Action): string =>
  action.key === undefined ? "" : ` (key ${keyText(action.key as string | Record<string, string>)} not used: a Web Dynpro app opens at its first screen; enter the key in its field)`;

/** What the page shows after an open of an object's address (deeplink.ts ui5Landed). */
export type Landed = ReturnType<typeof ui5Landed>;

/**
 * After an open of an object's address (`asked`), what the answer says when the page does not show that object:
 * SAP's message page (ObjectNotShown: "The requested data was not found.", which an address without the keys the app
 * needs also gets), or another object (ActionError); undefined when it shows that object, or a page of another kind.
 * The agent is not to read SAP's message as a fact about the object (SAP-256), unless the app's service said it
 * (`link`, ui5DeepLink: none of that key). An open judged navigation changes nothing, and the answer says so; one judged
 * a write (`mayWrite`, writes on) does not, and the object's own draft is where it lands. `byKey`: open with "key" is
 * offered, unless the app was asked for the object's route (`link`) or that open was the key's.
 */
export function missedAnswer(said: string, seen: Landed, asked: AddressObject, o: { mayWrite: boolean; link?: DeepLink; byKey?: boolean }): ActionError | undefined {
  const unchanged = o.mayWrite ? "" : "; nothing was changed";
  if (seen.message !== undefined) {
    const head = `${said}: SAP shows "${seen.message.slice(0, 120)}" instead of the object, so it is not open${unchanged}.`;
    const why = o.link && "why" in o.link ? o.link : undefined;
    const upper = (t: string) => `${t.charAt(0).toUpperCase()}${t.slice(1)}`;
    if (why?.sure) return new ObjectNotShown(`${head} ${upper(why.why)}${/^there is no /.test(why.why) ? "." : "; open it from the app's list."}`);
    if (o.link) return new ObjectNotShown(`${head} That does not mean the object is missing.`);
    const keyed = o.byKey !== false && asked.objects === 1 && asked.key !== undefined && intentOf(asked.intent) ? `by its key, ${JSON.stringify({ do: "open", app: asked.intent, key: asked.key })}, or ` : "";
    return new ObjectNotShown(`${head} That does not mean the object is missing: open it ${keyed}from the app's list.`);
  }
  const other = seen.path ? otherObject(asked, seen.path, o.mayWrite) : undefined;
  return other ? new ActionError(`${said}: the page shows ${other.shown}, not ${other.asked}, so the object asked for is not open${unchanged}.`) : undefined;
}

/** How long after an open's address changed a dialog SAP raises for it is still the open's (0.6 s in the lab). */
export const DIALOG_GRACE_MS = 2500;

/**
 * The answer to an open that SAP answered with a browser dialog ("Invalid transaction code S_EPM_FPM_PO / Start of
 * transaction failed (rc=1)"): nothing was opened, what SAP said, and what to do instead.
 */
export function openDialogText(app: string, dialogs: string[]): string {
  const said = dialogs.map((d) => `"${d}"`).join(", ");
  const tcode = startGuiTcodes(app)?.[0];
  // A name that is no transaction may be a Web Dynpro application's (0.7.2 release check: S_EPM_FPM_PO).
  const wda = tcode && WDA_NAME.test(tcode) ? ` If it is a Web Dynpro application, open it with {"do":"open","app":"#Shell-startWDA?sap-ui2-wd-app-id=${tcode}"}; else` : "";
  const instead = tcode && NO_TRANSACTION.test(said)
    ? ` ${tcode} is no transaction of this system.${wda || " Instead,"} search the launchpad for the task's words ({"do":"open","app":"<words>"} names its apps).`
    : " Look at the screen, then choose another app.";
  return `open ${app}: SAP answered in a browser dialog ${said} (closed by the server), and nothing was opened.${instead}`;
}

/** After the apps a guessed intent's words name: the way to the app when it is none of them. */
export const NOT_LISTED = 'If none is the app, search by words of its title ({"do":"open","app":"<words>"}), not by another intent.';

/** " (the 5 closest of 23)", when the catalogs have more apps with those words than the answer names; `how`: what narrows them. */
export const closest = (found: { apps: LaunchpadApp[]; more?: number }, how = ""): string => (found.more ? ` (the ${found.apps.length} closest of ${found.apps.length + found.more}${how})` : "");

/** The apps an answer names: title, subtitle and the open action for each. */
export const appsText = (apps: LaunchpadApp[]): string => apps.map((x) => `${x.title}${x.subtitle ? ` (${x.subtitle})` : ""}: {"do":"open","app":${JSON.stringify(x.open ?? x.intent)}}`).join("; ");

/** SAP's user defaults as codes (USR01-DCPFM, USR01-DATFM) as a notation; undefined when neither is known. */
export function notationOfCodes(num: string | null, date: string | null): { sign?: "," | "."; spaced?: boolean; date?: string } | undefined {
  const out: { sign?: "," | "."; spaced?: boolean; date?: string } = {};
  if (num === " ") out.sign = ",";
  else if (num?.toUpperCase() === "X") out.sign = ".";
  else if (num?.toUpperCase() === "Y") {
    out.sign = ",";
    out.spaced = true;
  }
  const d = ({ "1": "DD.MM.YYYY", "2": "MM/DD/YYYY", "3": "MM-DD-YYYY", "4": "YYYY.MM.DD", "5": "YYYY/MM/DD", "6": "YYYY-MM-DD" } as Record<string, string>)[date ?? ""];
  if (d) out.date = d;
  return out.sign || out.date ? out : undefined;
}

/** The address a route is told by: the launchpad's state keys change on filter edits and say nothing (as ui5Look's PAGE line). */
export const route = (url: string) => url.replace(/(?<=[?&])sap-[ix]app-state(--history)?=[^&/]*&?/g, "").replace(/[?&]$/, "");
