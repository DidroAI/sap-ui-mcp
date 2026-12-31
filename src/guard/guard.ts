/**
 * Guardrails, applied by the server whatever the agent decides:
 * - which systems the server may touch (SAP_ALLOW_SYSTEMS);
 * - which transactions it may open or work in (SAP_ALLOW_TCODES / SAP_BLOCK_TCODES);
 * - the command field, which only {"do":"okcode"} may use;
 * - what happens to actions that may write to the database (SAP_WRITE), and on which systems (SAP_WRITE_SYSTEMS);
 * - closing the logon or sessions (SAP_ALLOW_LOGOFF);
 * - OData from a tab, for SDK scripts only: reads, never anything else (decideOData).
 */
import { asksHome, isCommandField, WDA_NAME, wdaOfAddress } from "./action.js";
import type { ODataAssessment, ODataRequest } from "../core/odata.js";
import { tickOf } from "../core/tick.js";
import type { Action, Assessment, InnerApp, SessionInfo } from "../core/types.js";
import { vkeyName } from "../core/vkeys.js";
import { bareTcode, okcodeKind as entryKind, okcodeStart, SAVE_VKEYS, safeCode } from "./words.js";

/**
 * on (default): commits run; the client's own tool approval is the only question. off: read-only, every
 * commit refused. SAP authorisations and the system the agent works in are the boundary (docs/security.md).
 */
export type WriteMode = "off" | "on";

/**
 * Said where a write is refused because SAP_WRITE is "confirm": that mode (each write waiting for the user's
 * yes) was removed, and the setting reads as off, so nobody who chose to be asked starts writing unasked.
 */
export const CONFIRM_REMOVED = "SAP_WRITE=confirm was removed and now means off. Set SAP_WRITE=on to allow writes, or off to drop this note.";

/** @experimental */
export interface Policy {
  write: WriteMode;
  /**
   * "ABA", "ABA/800", "origin:https://host[:port]"; empty = every system. An origin entry allows the sessions at that
   * origin that name no system (a cloud launchpad: SAP names no SID or client for it); see systemRefusal.
   */
  allowSystems: string[];
  allowTcodes: string[];
  blockTcodes: string[];
  /**
   * May the agent end SAP sessions or the logon (/nex, /nend, /i, Log Off)?
   * Off by default, also with SAP_WRITE=on: it drops the unsaved work of every
   * session of the user, and nothing more can be done until the user logs on again.
   */
  allowLogoff?: boolean;
  /** SAP_WRITE was "confirm", now read as off: refusals say so (CONFIRM_REMOVED). */
  confirmRemoved?: boolean;
  /**
   * SAP_WRITE_SYSTEMS: with writes on, the only systems they run on, written as SAP_ALLOW_SYSTEMS is ("SBX", "SBX/100",
   * "origin:https://host[:port]"); empty or absent: every system. On any other session writes are off (policyOn). It only
   * narrows: SAP_WRITE=off holds on every system, the list or not.
   */
  writeSystems?: string[];
  /**
   * Set by policyOn only: writes are off on this session because SAP_WRITE_SYSTEMS does not name it (`here`: its system,
   * or why it is not known). Refusals name the list.
   */
  writesOnlyOn?: { systems: string[]; here: string };
}

/** The entries of a list setting, upper case; an origin entry ("origin:https://...") keeps its case for its error. */
const list = (v: string | undefined) =>
  (v ?? "")
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => (ORIGIN_PREFIX.test(s) ? s : s.toUpperCase()));

/**
 * A transaction ("VA03", "/SAPAPO/SDP94", "V/08") or a Fiori app ("SALESORDER-MANAGE"), as the lists spell them. A slash
 * inside only after one or two characters (V/08, V/LD): "SAPAPO/SDP94" is a namespace without its first slash, which
 * would match nothing.
 */
const TCODE_ENTRY = /^(\/[A-Z0-9_]+\/)?[A-Z0-9_.]+$|^[A-Z0-9]{1,2}\/[A-Z0-9_.]+$|^[A-Z0-9_]+-[A-Z0-9_]+$/;
/** A system ("ABA") or a system and client ("ABA/800"). */
const SYSTEM_ENTRY = /^[A-Z0-9_]+(\/\d{1,3})?$/;
/** An origin entry of SAP_ALLOW_SYSTEMS, by its prefix, in any case. */
const ORIGIN_PREFIX = /^origin:/i;
/** The prefix of an origin entry, as the lists keep it. */
export const ORIGIN = "origin:";

/**
 * An origin entry as the lists keep it ("origin:https://host.example.com:8443"): the scheme, host and port of a web
 * address, lower case and without a default port, so it compares with a session's origin as text. Undefined when the
 * entry is not exactly that: another scheme, a path, a query, a user, or a wildcard ("*" matches nothing, it would
 * read as a name).
 */
export function originEntry(entry: string): string | undefined {
  if (!ORIGIN_PREFIX.test(entry)) return undefined;
  const text = entry.slice(ORIGIN.length).trim();
  if (!/^https?:\/\/[^/?#*@\s\\%]+\/?$/i.test(text)) return undefined;
  try {
    const u = new URL(text);
    if ((u.protocol !== "https:" && u.protocol !== "http:") || !u.hostname || u.username || u.password) return undefined;
    return `${ORIGIN}${u.origin}`;
  } catch {
    return undefined;
  }
}

/** The origin of a session's address ("https://host:8443"), lower case; undefined when it has none (SAP GUI) or it is no web address. */
export function originOf(s: Pick<SessionInfo, "url">): string | undefined {
  if (!s.url) return undefined;
  try {
    const u = new URL(s.url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.origin : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The entries of a list setting, checked: a mistyped entry ("SE*", "/nSE38") would match nothing, and
 * a block list that blocks nothing fails open. A Fiori app may be written "#SalesOrder-manage".
 */
export function checkedList(name: string, entries: string[], kind: "tcode" | "system" = "tcode"): string[] {
  if (kind === "system") {
    const origins = entries.filter((e) => ORIGIN_PREFIX.test(e));
    const badOrigins = origins.filter((e) => !originEntry(e));
    if (badOrigins.length)
      throw new Error(
        `${name}: ${badOrigins.map((b) => `"${b}"`).join(", ")} ${badOrigins.length === 1 ? "is" : "are"} not an origin entry. Write origin:https://host or origin:https://host:port: the scheme, host and port only, no path and no wildcards.`,
      );
  }
  // "SBX 100" reads as two entries: SBX (every client) and a system "100". No SAP system id is digits only.
  const clients = kind === "system" ? entries.filter((e) => /^\d{1,3}$/.test(e)) : [];
  if (clients.length) throw new Error(`${name}: "${clients[0]}" is a client, not a system: write the system and its client together, as ABA/${clients[0]}.`);
  const out = entries.map((e) => (kind === "tcode" ? e.replace(/^#/, "") : (originEntry(e) ?? e)));
  const bad = out.filter((e) => !(kind === "tcode" ? TCODE_ENTRY : SYSTEM_ENTRY).test(e) && !(kind === "system" && e.startsWith(ORIGIN)));
  if (bad.length)
    throw new Error(
      `${name}: ${bad.map((b) => `"${b}"`).join(", ")} ${bad.length === 1 ? "is" : "are"} not ${kind === "tcode" ? "a transaction code (VA03, V/08, /SAPAPO/SDP94; a namespace starts with /) or a Fiori app (SalesOrder-manage); no wildcards or /n" : "a system (ABA), system/client (ABA/800) or origin:https://host[:port]"}`,
    );
  return out;
}

/** @experimental */
export function policyFromEnv(env: Record<string, string | undefined> = process.env): Policy {
  // An empty value counts as unset: clients such as Claude Desktop pass "" for a setting left blank.
  const w = (env.SAP_WRITE?.trim() || "on").toLowerCase();
  // Configs written for confirm mode (and Claude Desktop's stored setting) keep starting, read-only.
  const confirmRemoved = w === "confirm";
  if (w !== "off" && w !== "on" && !confirmRemoved) throw new Error(`SAP_WRITE must be on or off (got "${env.SAP_WRITE}")`);
  const off = (env.SAP_ALLOW_LOGOFF?.trim() || "off").toLowerCase();
  if (off !== "off" && off !== "on") throw new Error(`SAP_ALLOW_LOGOFF must be off or on (got "${env.SAP_ALLOW_LOGOFF}")`);
  const allowSystems = checkedList("SAP_ALLOW_SYSTEMS", list(env.SAP_ALLOW_SYSTEMS), "system");
  const writeSystems = checkedList("SAP_WRITE_SYSTEMS", list(env.SAP_WRITE_SYSTEMS), "system");
  writeSystemsWithin("SAP_WRITE_SYSTEMS", writeSystems, "SAP_ALLOW_SYSTEMS", allowSystems);
  return {
    write: confirmRemoved ? "off" : w,
    ...(confirmRemoved ? { confirmRemoved } : {}),
    allowLogoff: off === "on",
    allowSystems,
    allowTcodes: checkedList("SAP_ALLOW_TCODES", list(env.SAP_ALLOW_TCODES)),
    blockTcodes: checkedList("SAP_BLOCK_TCODES", list(env.SAP_BLOCK_TCODES)),
    ...(writeSystems.length ? { writeSystems } : {}),
  };
}

/**
 * Is system entry `e` ("DEV", "DEV/100" or "origin:https://host") inside what `limit` allows? An empty limit allows all.
 * An origin entry is inside only when the limit names that same origin: no system entry allows a session that names none.
 */
export function systemWithin(limit: readonly string[], e: string): boolean {
  if (!limit.length) return true;
  if (e.startsWith(ORIGIN)) return limit.includes(e);
  const [sys, cl] = e.split("/");
  return sidAllowed(limit, sys, cl);
}

/**
 * The write list must lie inside the list of systems the server may touch at all: an entry outside it ("PRD" with
 * SAP_ALLOW_SYSTEMS=SBX, or "SBX" with SAP_ALLOW_SYSTEMS=SBX/100) names a system the server never works in, a mistake
 * that is said at start, as any other wrong entry is.
 */
export function writeSystemsWithin(name: string, writeSystems: readonly string[], allowName: string, allowSystems: readonly string[], who = "the server"): void {
  const outside = writeSystems.filter((e) => !systemWithin(allowSystems, e));
  // "SBX" where only clients of SBX are allowed: the server does work on SBX, in those clients.
  const wider = outside.find((e) => !e.includes("/") && !e.startsWith(ORIGIN) && allowSystems.some((a) => a.startsWith(`${e}/`)));
  if (wider)
    throw new Error(`${name}: "${wider}" names every client of ${wider}, but ${allowName} allows only ${allowSystems.filter((a) => a.startsWith(`${wider}/`)).join(", ")}. Write those clients (${wider}/<client>), or add ${wider} to ${allowName}.`);
  if (outside.length)
    throw new Error(
      `${name}: ${outside.map((x) => `"${x}"`).join(", ")} ${outside.length === 1 ? "is" : "are"} not inside ${allowName} (${allowSystems.join(", ")}): ${who} never works there. Remove ${outside.length === 1 ? "it" : "them"} from ${name}, or add ${outside.length === 1 ? "it" : "them"} to ${allowName}.`,
    );
}

/** Does a system entry ("ABA", "ABA/800") of the list allow this system and client? Origin entries allow no system. */
export function sidAllowed(entries: readonly string[], system: string | undefined, client: string | undefined): boolean {
  const sys = (system ?? "").trim().toUpperCase();
  const cl = (client ?? "").trim().toUpperCase();
  if (!sys) return false;
  return entries.some((a) => {
    if (a.startsWith(ORIGIN)) return false;
    const [aSys, aCl] = a.split("/");
    return aSys === sys && (!aCl || aCl === cl);
  });
}

/** The words for a system and its client: "ABA/800", "ABA", "(unknown)". */
const systemName = (system: string | undefined, client: string | undefined) => (system?.trim() ? `${system.trim()}${client ? `/${client}` : ""}` : "(unknown)");

/** A Fiori launchpad tab that names no system (a cloud launchpad): the only kind of session an origin entry may allow. */
export const unnamedLaunchpad = (s: Partial<SessionInfo>): boolean => s.surface === "fiori" && !s.system?.trim() && !!originOf(s);

/**
 * Why SAP_ALLOW_SYSTEMS keeps the server off this session, or undefined. A session that names a system must match a
 * system entry ("ABA", "ABA/800"). A Fiori launchpad that names none (a cloud launchpad: SAP gives no SID or client)
 * passes only an origin entry of exactly its origin ("origin:https://host:8443"), never a system entry; any other
 * session that names none is refused. Each app inside such a launchpad (`inner`) is judged as a session of its own:
 * one that names a system must match a system entry, one that names none must be at an origin the list names.
 */
export function systemRefusal(policy: Policy, s: Partial<SessionInfo>): string | undefined {
  if (policy.allowSystems.length === 0) return undefined;
  if (s.system?.trim()) return sidAllowed(policy.allowSystems, s.system, s.client) ? undefined : `System ${systemName(s.system, s.client)} is outside SAP_ALLOW_SYSTEMS.`;
  const origin = originOf(s);
  if (!unnamedLaunchpad(s) || !policy.allowSystems.includes(`${ORIGIN}${origin}`))
    return unnamedLaunchpad(s) ? `SAP names no system for this launchpad. To allow it, the user adds ${ORIGIN}${origin} to SAP_ALLOW_SYSTEMS.` : "System (unknown) is outside SAP_ALLOW_SYSTEMS.";
  for (const x of s.inner ?? []) {
    // Read for SAP_WRITE_SYSTEMS only: the systems the server may touch are judged as before.
    if (x.unread || x.alias) continue;
    if (x.system?.trim()) {
      if (!sidAllowed(policy.allowSystems, x.system, x.client)) return `System ${systemName(x.system, x.client)}, which the app in this launchpad tab runs on, is outside SAP_ALLOW_SYSTEMS.`;
    } else if (!x.origin) return "The app in this launchpad tab could not be read, so SAP_ALLOW_SYSTEMS cannot be checked. Look again in a moment (sap_look).";
    else if (!policy.allowSystems.includes(`${ORIGIN}${x.origin}`)) return `The app in this launchpad tab runs at ${x.origin} and names no system: it is outside SAP_ALLOW_SYSTEMS.`;
  }
  return undefined;
}

/** Is this session one the server may touch (systemRefusal)? Unknown system ids pass only when no list is set. */
export function systemAllowed(policy: Policy, s: Partial<SessionInfo>): boolean {
  return systemRefusal(policy, s) === undefined;
}

/**
 * The system this session writes to when SAP_WRITE_SYSTEMS does not name it ("PRD/100"), or why it is not known;
 * undefined when the list names it or no list is set. Fail closed: what the server cannot read is not listed.
 * - A session that names its system is judged by the system entries only: "SBX" names every client of SBX,
 *   "SBX/100" only client 100, so a session that shows no client is not in it.
 * - A Fiori launchpad that names no system (a cloud launchpad) by an origin entry of exactly its origin, as in
 *   SAP_ALLOW_SYSTEMS; any other session that names none (a Web GUI or Web Dynpro tab on its logon page) is not listed.
 * - Each app in a launchpad tab (`inner`: Web GUI, Web Dynpro, a UI5 app of another origin, a frame the server does
 *   not read, a system alias) is judged too, as a write there goes to its system: by its system, else by an origin
 *   entry of its origin; an alias, or one that could not be read, is not listed.
 */
export function unlistedWriteSystem(policy: Pick<Policy, "writeSystems">, s: Partial<SessionInfo>): string | undefined {
  const entries = policy.writeSystems ?? [];
  if (!entries.length) return undefined;
  const self = s.system?.trim() ? unlistedApp(entries, s) : unnamedLaunchpad(s) ? unlistedApp(entries, { origin: originOf(s) as string }) : "a system the server cannot read";
  if (self) return self;
  for (const x of s.inner ?? []) {
    const r = unlistedApp(entries, x);
    if (r) return `${r}, which the app in this launchpad tab runs on`;
  }
  return undefined;
}

/** Why the write list does not name this system, origin or alias (unlistedWriteSystem), or undefined when it does. */
function unlistedApp(entries: readonly string[], x: InnerApp): string | undefined {
  if (x.alias) return `the system alias ${x.alias} (sap-system), which no entry can name`;
  if (x.system?.trim()) {
    if (sidAllowed(entries, x.system, x.client)) return undefined;
    // Listed with a client, and the session shows none (a launchpad opened without sap-client): said so.
    const sys = x.system.trim().toUpperCase();
    return !x.client?.trim() && entries.some((e) => e.startsWith(`${sys}/`)) ? `${sys} (the server cannot read its client)` : systemName(x.system, x.client);
  }
  if (x.origin && entries.includes(`${ORIGIN}${x.origin}`)) return undefined;
  if (!x.origin) return "a system the server cannot read";
  return x.unread ? `${x.origin} (a page the server does not read)` : `${x.origin} (SAP names no system there)`;
}

/**
 * The policy as it holds on this session. With writes on and SAP_WRITE_SYSTEMS set, a session the list does not name
 * (unlistedWriteSystem) gets writes off, and `writesOnlyOn` so that its refusals name the list: a write there is
 * refused and handed over exactly as with SAP_WRITE=off. A session it names gets the policy marked as judged on its
 * session (`decide` runs a write under a list only then). Without a list, or with writes off, the policy as it is.
 * Every judgement of an action on a session (assess's `writes`, decide, preparedStep) takes the session's policy, read
 * right before it.
 * @experimental
 */
export function policyOn(policy: Policy, s: Partial<SessionInfo>): Policy {
  if (policy.write !== "on" || !policy.writeSystems?.length) return policy;
  const here = unlistedWriteSystem(policy, s);
  return here === undefined ? onListed(policy) : { ...policy, write: "off", writesOnlyOn: { systems: policy.writeSystems, here } };
}

/**
 * The policies policyOn gave for a session SAP_WRITE_SYSTEMS names. A policy with a write list that did not come from
 * policyOn (a caller that forgot the session, a copy) runs no write: `decide` judges it as off. A missed caller then
 * refuses writes on the listed systems too, which shows, instead of writing on every system, which would not.
 */
const LISTED = new WeakSet<Policy>();
const onListed = (policy: Policy): Policy => {
  const p = Object.freeze({ ...policy });
  LISTED.add(p);
  return p;
};
/** The policy `decide` judges by: one with a write list that policyOn did not scope to a listed session is off. */
function scoped(policy: Policy, assessment: Assessment): Policy {
  if (policy.write !== "on" || !policy.writeSystems?.length) return policy;
  if (!LISTED.has(policy)) return { ...policy, write: "off", writesOnlyOn: { systems: policy.writeSystems, here: "a session the server did not check" } };
  // A listed session, and an action that goes elsewhere (a Fiori open whose target is on another system): judged there.
  const there = assessment.writesTo && unlistedApp(policy.writeSystems, assessment.writesTo);
  return there ? { ...policy, write: "off", writesOnlyOn: { systems: policy.writeSystems, here: `${there}, where this action goes` } } : policy;
}

/** The write setting on this session: SAP_WRITE, off where SAP_WRITE_SYSTEMS does not name it (policyOn). */
export const writesOn = (policy: Policy, s: Partial<SessionInfo>): WriteMode => policyOn(policy, s).write;

/**
 * What a command typed into the command field does, as far as the guard cares, read by words.ts as the
 * surfaces read it (okcodeStart, okcodeKind):
 * - transaction: it opens one, named without its starts and parameters ("/nVA01", "/oVA01", "/*VA01",
 *   "/n*SE38 X=1;DYNP_OKCODE=STRT", "*SE38 X=1", "/nSE38;x", "/n/SAPAPO/SDP94", "VA01" alone), or a Fiori
 *   app ("#SalesOrder-manage", "/nShell-startGUI~1?..."): a Fiori tab opens it, so the lists judge it as open;
 * - close: it ends sessions or the logon ("/nex", "/nend x", "/i", "/i3"). These are not
 *   transactions: the allow and block lists do not apply, the surface's rules decide;
 * - other: a function key ("/11"), "/n" alone, "/o" alone (the session list), "/h", "=SAVE"...
 */
export type Okcode = { kind: "transaction"; tcode: string } | { kind: "close" } | { kind: "other" };

export function okcodeKind(value: unknown): Okcode {
  if (typeof value !== "string") return { kind: "other" };
  const { starts, name, rest } = okcodeStart(value);
  // A namespace without "/n" ("/IWFND/MAINT_SERVICE"): SAP may read "/i" and close a session (the surface says
  // so), or open the transaction: the lists judge it too.
  if (!starts.length && name.startsWith("/")) return { kind: "transaction", tcode: name };
  if (entryKind(value).kind === "closes") return { kind: "close" };
  // A word alone is a transaction on SAP Easy Access; not a number ("11") or a code that only moves ("P+").
  if (!name || (!starts.length && (/^\d+$/.test(name) || (rest && safeCode(value))))) return { kind: "other" };
  return { kind: "transaction", tcode: name };
}

/** An address that starts with a launchpad intent. */
const INTENT = /^#?[A-Za-z0-9_]+-[A-Za-z0-9_]+/;

/** The transaction an okcode would open (okcodeKind), or the Fiori app an open action names, if any. */
export function tcodeOf(action: Action): string | undefined {
  // Fiori: the app an open action names, as the lists spell an intent ("#SalesOrder-manage?..." -> "SALESORDER-MANAGE").
  if (action.do === "open") {
    if (typeof action.app !== "string") return undefined;
    // A Web Dynpro application by its name ("/SCMTMS/FRE_ORDER"): the lists judge it as a transaction, as the session's.
    if (WDA_NAME.test(action.app.trim())) return action.app.trim().toUpperCase();
    // A Web Dynpro application's address ("/sap/bc/webdynpro/scmtms/fre_order"): the application it opens, by its name.
    const wda = wdaOfAddress(action.app);
    if (wda) return "app" in wda ? wda.app : undefined;
    return /^#?([A-Za-z0-9_]+-[A-Za-z0-9_]+)/.exec(action.app.trim())?.[1]?.toUpperCase();
  }
  if (action.do !== "okcode") return undefined;
  const k = okcodeKind(action.value);
  return k.kind === "transaction" ? k.tcode : undefined;
}

/**
 * The %XX escapes of a text that decode undone, the rest kept as written: "100%" stays "100%", "%45%C4" is
 * "E%C4" (an ASCII escape always decodes, so a stray byte cannot keep a letter of a function code escaped).
 */
function undoEscapes(s: string): string {
  return s.replace(/(?:%[0-9A-Fa-f]{2})+/g, (run) => {
    try {
      return decodeURIComponent(run);
    } catch {
      return run.replace(/%[0-7][0-9A-Fa-f]/g, (e) => String.fromCharCode(Number.parseInt(e.slice(1), 16)));
    }
  });
}

/**
 * A launchpad address as SAP may read it, round by round: "+" a space and its escapes undone, as the launchpad
 * does once; then again while what that gave still holds an escape that decodes, so "DYNP_OKCOD%2545" ends as
 * "DYNP_OKCODE", and "100%25" as "100%", a literal "%". Undefined when the address does not decode at all (a
 * "%" without two hex digits, a broken UTF-8 escape) or is still escaped after 4 rounds: what it runs is unknown.
 */
export function decodeRounds(text: string): string[] | undefined {
  let s: string;
  try {
    s = decodeURIComponent(text.replace(/\+/g, " "));
  } catch {
    return undefined;
  }
  const rounds = [s];
  for (;;) {
    const next = undoEscapes(s.replace(/\+/g, " "));
    if (next === s) return rounds;
    if (rounds.length === 4) return undefined;
    s = next;
    rounds.push(s);
  }
}

/** The address as SAP reads it in the end (decodeRounds' last round), or undefined when it does not decode. */
export function decodeIntent(text: string): string | undefined {
  return decodeRounds(text)?.at(-1);
}

/** The launchpad's app that starts a transaction in Web GUI: "#Shell-startGUI?sap-ui2-tcode=VA02". */
const START_GUI = "SHELL-STARTGUI";

/**
 * The transactions a Shell-startGUI address starts, from its decoded text ("sap-ui2-tcode=*VA02%20VBAK-VBELN=1"
 * -> ["VA02"]): read as an okcode is read (okcodeStart), the value without its "*", "/n", "/o" or "/*" and the
 * spaces after each ("* SE38", "/n SE38" -> "SE38"), up to the first character no transaction has. A command
 * ("/h") is kept as written, for the lists to refuse. Undefined when the address does not decode.
 */
export function startGuiTcodes(text: string): string[] | undefined {
  const plain = decodeIntent(text);
  if (plain === undefined) return undefined;
  const out: string[] = [];
  for (const m of plain.matchAll(/[?&]sap-ui2-tcode=([^&#]*)/gi)) {
    const { name, rest } = okcodeStart(m[1] ?? "");
    const t = name || rest.split(/[\s;&?#]/)[0];
    if (t) out.push(t);
  }
  return out;
}

/** The launchpad's app that starts a Web Dynpro application: "#Shell-startWDA?sap-ui2-wd-app-id=/SCMTMS/FRE_ORDER". */
const START_WDA = "SHELL-STARTWDA";

/**
 * A sap-ui2-wd-app-id value: an optional namespace (leading "/" optional), the name, then at most a "/" and a
 * parameter tail (";x", "?x=1"). Anything else is not a Web Dynpro name the lists could be compared with.
 */
const WDA_APP_ID = /^(?:\/?([A-Z0-9_]{1,20})\/)?([A-Z0-9_]{1,40})\/?(?:[\s;?].*)?$/s;

/**
 * The Web Dynpro applications a Shell-startWDA address starts, from its decoded text, as the lists spell them
 * ("sap-ui2-wd-app-id=%2Fscmtms%2Ffre_order%2F" -> ["/SCMTMS/FRE_ORDER"]). Undefined when the address does not
 * decode or names something that is not a Web Dynpro application: what it starts cannot be checked.
 */
export function startWdaApps(text: string): string[] | undefined {
  const plain = decodeIntent(text);
  if (plain === undefined) return undefined;
  const out: string[] = [];
  for (const m of plain.matchAll(/[?&]sap-ui2-wd-app-id=([^&#]*)/gi)) {
    const v = (m[1] ?? "").trim().toUpperCase();
    if (!v) continue;
    const w = WDA_APP_ID.exec(v);
    if (!w) return undefined;
    out.push(w[1] ? `/${w[1]}/${w[2]}` : (w[2] as string));
  }
  return out;
}

/**
 * Why the transaction lists refuse what an action opens, or undefined: the transaction or app (tcodeOf) and,
 * for Shell-startGUI and Shell-startWDA, each transaction or Web Dynpro application it starts (startGuiTcodes,
 * startWdaApps). An address that does not decode, or names no Web Dynpro application, is refused while a list is set.
 */
export function listRefusal(policy: Policy, action: Action): string | undefined {
  // "/nSMEN", also sent as "/n" from a transaction (homeOkcode): SAP Easy Access. A blocked SMEN is refused; an allow
  // list need not name it, as a session may sit on Easy Access under one (stayRefusal).
  if (asksHome(action)) return policy.blockTcodes.includes("SMEN") ? tcodeRefusal(policy, "SMEN") : undefined;
  const outer = tcodeOf(action);
  const refused = tcodeRefusal(policy, outer);
  if (refused || (outer !== START_GUI && outer !== START_WDA)) return refused;
  const shell = outer === START_GUI ? "Shell-startGUI" : "Shell-startWDA";
  const text = String((action.do === "open" ? action.app : action.value) ?? "");
  const inner = outer === START_GUI ? startGuiTcodes(text) : startWdaApps(text);
  if (inner === undefined) {
    if (!policy.blockTcodes.length && !policy.allowTcodes.length) return undefined;
    const lists = "so what it starts cannot be checked against SAP_ALLOW_TCODES and SAP_BLOCK_TCODES";
    return decodeIntent(text) === undefined ? `the ${shell} address does not decode, ${lists}. Write a literal "%" as %25, and escape the address once.` : `the ${shell} address names no Web Dynpro application, ${lists}. Give sap-ui2-wd-app-id as /NAMESPACE/NAME or NAME.`;
  }
  for (const t of inner) {
    const r = tcodeRefusal(policy, t);
    if (r) return `${r}, and ${shell} would start it`;
  }
  return undefined;
}

/**
 * An okcode of a code alone ("UER1", "SE38"), no start and no parameter: on SAP Easy Access SAP starts that
 * transaction, inside a transaction it runs it as a function code of the screen. Only the screen tells which.
 */
export function codeAlone(action: Action): boolean {
  return action.do === "okcode" && typeof action.value === "string" && bareTcode(action.value);
}

/**
 * listRefusal for an action judged with what the surface read on its screen: a code alone that the surface read as a
 * function code of the screen (Assessment.functionCode, SAP-211) meets SAP_BLOCK_TCODES only. An action with a start
 * or a parameter is a transaction whatever the surface said.
 */
export function judgedListRefusal(policy: Policy, action: Action, assessment: Pick<Assessment, "functionCode">): string | undefined {
  if (assessment.functionCode && codeAlone(action)) return policy.blockTcodes.length ? tcodeRefusal({ ...policy, allowTcodes: [] }, tcodeOf(action)) : undefined;
  return listRefusal(policy, action);
}

/**
 * listRefusal for an action judged before its screen is known (a batch's steps, before any runs): a code alone meets
 * SAP_BLOCK_TCODES only; SAP_ALLOW_TCODES judges it on its screen when its turn comes (`decide`).
 */
export function unseenListRefusal(policy: Policy, action: Action): string | undefined {
  return judgedListRefusal(policy, action, { functionCode: codeAlone(action) });
}

export { isCommandField };

/**
 * Why an action on the command field is refused, or undefined. Typing a command
 * there with "set" and sending it with Enter would pass every okcode rule
 * (transaction lists, function codes that save): the only way in is
 * {"do":"okcode"}, which the guard reads.
 */
export function commandFieldRefusal(action: Action): string | undefined {
  if (action.do === "okcode" || !isCommandField(action.id)) return undefined;
  // The agent's own command as the example, when it typed one (FIN-01: told "/nVA03", it ran /nVA03).
  const typed = typeof action.value === "string" && !/[\r\n]/.test(action.value) ? action.value.trim().slice(0, 40) : "";
  // Only a command (/n, /o, /*) or a bare transaction code: "=SAVE" or "/h" echoed would be refused again.
  const own = /^\/[nNoO*]/.test(typed) ? typed : /^[A-Za-z0-9_]+$/.test(typed) ? `/n${typed}` : "/n<transaction>";
  return `"${action.do}" on the command field is not allowed. To run a command, use {"do":"okcode","value":${JSON.stringify(own)}}.`;
}

/** Screens every session starts from: with SAP_ALLOW_TCODES set, a session may still sit on them. */
const HOME = new Set(["SESSION_MANAGER", "SMEN", "S000", "SHELL-HOME"]);

/** A transaction as the lists spell it ("VA01 (start)" -> "VA01"). */
const listed = (text: string | undefined): string | undefined => (text ?? "").trim().split(/\s+/)[0]?.toUpperCase() || undefined;

/** The transaction a session shows, as the lists spell it ("VA01 (start)" -> "VA01"). */
export function currentTcode(s: Pick<SessionInfo, "transaction">): string | undefined {
  return listed(s.transaction);
}

/**
 * Whether two transactions name the same screen, as the lists read them: "VA02 (start)" is VA02, and the home
 * screens (SESSION_MANAGER, SMEN, S000) are one.
 */
export function sameTransaction(a: string | undefined, b: string | undefined): boolean {
  const x = listed(a);
  const y = listed(b);
  return x !== undefined && y !== undefined && (x === y || (HOME.has(x) && HOME.has(y)));
}

/**
 * Why the transaction a session is in is refused, or undefined. Menus, favourites and tree nodes open transactions without an okcode.
 * A launchpad tab is checked twice: its app (`transaction`, "Shell-startGUI") and the transaction its Web GUI app runs (`gui`,
 * "SE38") or its Web Dynpro app (`wda`, "/SCMTMS/FRE_ORDER"), so a list that names either one catches the tab however it
 * got there (a tile, a link, a menu inside Web GUI).
 */
export function sessionRefusal(policy: Policy, s: Pick<SessionInfo, "transaction" | "gui" | "wda">): string | undefined {
  const check = (t: string | undefined, where = "") => {
    if (!t) return undefined;
    if (policy.blockTcodes.includes(t)) return `transaction ${t}${where} is blocked (SAP_BLOCK_TCODES)`;
    if (policy.allowTcodes.length && !policy.allowTcodes.includes(t) && !HOME.has(t)) return `transaction ${t}${where} is not in SAP_ALLOW_TCODES`;
    return undefined;
  };
  return check(currentTcode(s)) ?? check(listed(s.gui), " (run by the Web GUI app in this launchpad tab)") ?? check(listed(s.wda), " (the Web Dynpro app in this launchpad tab)");
}

/** Does this action leave the current transaction ("/n", a session close, or opening a transaction the lists allow)? */
export function leavesTransaction(policy: Policy, action: Action): boolean {
  if (action.do === "open") return !!tcodeOf(action) && !listRefusal(policy, action);
  if (action.do !== "okcode" || typeof action.value !== "string") return false;
  if (/^\/n$/i.test(action.value.trim())) return true;
  const k = okcodeKind(action.value);
  if (k.kind === "close") return true;
  return k.kind === "transaction" && /^\/[nN*]/.test(action.value.trim()) && !listRefusal(policy, action);
}

/**
 * Why the transaction the session is in refuses this action, or undefined. An open by an app's title or business
 * object names no transaction until the driver resolves it: before the assessment it passes, after it (`assessment`)
 * it is judged on the intent it resolved to (`asJudged`), as `decide` judges it. Callers check before and after assess.
 */
export function stayRefusal(policy: Policy, info: Pick<SessionInfo, "transaction" | "gui" | "wda"> & { surface?: string }, action: Action, assessment?: Assessment): string | undefined {
  const here = sessionRefusal(policy, info);
  if (!here) return undefined;
  const a = assessment ? asJudged(action, assessment) : action;
  if (leavesTransaction(policy, a)) return undefined;
  // In a launchpad tab, a name that is no intent ("Customer", "Manage Questions") is a title until the driver resolves it.
  const title = a.do === "open" && typeof a.app === "string" && !!a.app.trim() && !INTENT.test(a.app.trim()) && (info.surface === "fiori" || !tcodeOf(a));
  if (!assessment && title) return undefined;
  return here;
}

/** Why a transaction is refused, or undefined when allowed. */
export function tcodeRefusal(policy: Policy, tcode: string | undefined): string | undefined {
  if (!tcode) return undefined;
  const t = tcode.toUpperCase();
  if (policy.blockTcodes.includes(t)) return `transaction ${t} is blocked (SAP_BLOCK_TCODES)`;
  if (policy.allowTcodes.length && !policy.allowTcodes.includes(t)) return `transaction ${t} is not in SAP_ALLOW_TCODES`;
  return undefined;
}

/**
 * After a write that did not run: how to leave the transaction so SAP drops the input and the document's
 * lock. Live 2026-11-20, agents stopped as told and left VA02 or MM02 open with the lock held, offering the
 * user to press Save; the next user (or the next run) was then blocked from that document.
 */
export const LEAVE_UNSAVED =
  'Preserve pre-existing edits. If you are unsure what leaving would discard, stay on the screen and ask the user. If you opened the transaction and only your own disposable input would be lost, leave without saving to release the lock. Use {"do":"okcode","value":"/n"} or Back (F3) and confirm the loss of that input.';

/** LEAVE_UNSAVED for a Fiori app: no command field there; a draft is discarded by its own button. */
export const LEAVE_UNSAVED_FIORI =
  'Preserve pre-existing drafts and edits. If you are unsure what leaving would discard, stay on the page and ask the user. Use "Discard Draft" only for a draft you created whose contents are entirely your own disposable input. For a non-draft page, use Back or {"do":"open","app":"#Shell-home"} only if any input lost is your own and disposable.';

/**
 * The name a user knows a key by: "Ctrl+S" for Save (F11 in SAP GUI too), "F8", "Ctrl+N", a key the agent wrote by
 * its name as SAP names it ("Control+s" -> "Ctrl+S"); else "key N". On macOS (`mac`, Web GUI) SAP's Ctrl is the Cmd
 * key, and Meta stands for it: "Cmd+S", "Cmd+Shift+F7" (#236: there the Ctrl key does something else).
 */
function keyName(key: unknown, mac = false): string {
  const n = Number(key);
  let name = Number.isInteger(n) && String(key ?? "").trim() !== "" ? (SAVE_VKEYS.has(n) ? "Ctrl+S" : vkeyName(n)) : undefined;
  if (name === undefined && typeof key === "string" && key.trim() && !/^\d+$/.test(key.trim())) {
    const parts = key.split("+").map((p) => p.trim());
    const base = parts.pop() ?? "";
    const ctrl = mac ? /^(ctrl|control|meta|cmd|command)$/i : /^(ctrl|control)$/i;
    const mods = parts.map((p) => (ctrl.test(p) ? "Ctrl" : /^shift$/i.test(p) ? "Shift" : /^alt$/i.test(p) ? "Alt" : /^(meta|cmd|command)$/i.test(p) ? "Meta" : p));
    const order = ["Ctrl", "Alt", "Shift", "Meta"];
    const sorted = [...new Set(mods)].sort((a, b) => (order.indexOf(a) + 1 || 9) - (order.indexOf(b) + 1 || 9));
    name = [...sorted, base.length === 1 || /^f\d{1,2}$/i.test(base) ? base.toUpperCase() : base].join("+");
  }
  if (name === undefined) return `key ${String(key ?? "")}`;
  return mac ? name.replace(/^Ctrl\+/, "Cmd+") : name;
}

/**
 * The step a refused write leaves to the user, as they find it: what to do (press, tick, select, fill in, type a
 * command), the control's label (the name the reason quotes) and, on a screen the user sees (`at`), its id; a key by
 * the name the user knows. Field test rerun 2026-12-13: with no control named, agents stopped at the refused write and
 * said "failed" where they had said "ask".
 */
export function stepOf(action: Action, assessment: Assessment, at = true): string {
  if (action.do === "okcode") return `enter ${JSON.stringify(String(action.value ?? ""))} in the command field`;
  const key = action.do === "key" ? keyName(action.key, !!assessment.mac) : "";
  // The reader's note on a toolbar button behind ">>" or "More" is no part of its name.
  const reason = String(assessment.reason ?? "").replace(/ ?\(behind "[^"]*"\)/g, "");
  // A key on a popup quotes the popup's title or question, not a control: the key is pressed on that popup.
  const popup = /^(?:Enter|key \S+) on the popup "(.+)"/.exec(reason)?.[1];
  if (popup) return `press ${key || "Enter"} on the popup "${popup.length > 60 ? `${popup.slice(0, 57)}...` : popup}"`;
  // A label may hold quotes ('Put Incomplete Purchase Orders "On Hold"'): it ends at a quote before a space, ':', ',' or the end.
  // A key's reason names its button ('key 8 is the button "Execute (F8)"') or its function ("key 11: Save (Ctrl+S)", "key 11 is Save").
  const label =
    /"(.{1,80}?)"(?=$|[:\s,])/.exec(reason)?.[1] ?? (action.do === "key" ? /^key \S+(?::| is) (?!not )(?:the \w+ )?([^:"]{1,60}?)(?:: |$)/.exec(reason)?.[1] : undefined);
  const quoted = label ? `"${label.length > 60 ? `${label.slice(0, 57)}...` : label}"` : "";
  const raw = assessment.userPresses ?? (assessment.named ? action.id : (assessment.resolved ?? action.id));
  const id = action.do === "key" ? key : at && typeof raw === "string" ? raw : "";
  const verb = action.do === "select" ? "select" : action.do === "set" ? "fill in" : action.do === "check" ? (tickOf(action.value) === false ? "untick" : "tick") : "press";
  const value = action.do === "set" ? ` with ${JSON.stringify(String(action.value ?? "").slice(0, 40))}` : "";
  // A key's label may hold its name already ("Execute (F8)"): said once.
  // On macOS the label writes the key with spaces ("Post goods issue (Cmd Shift F7)"): compared without them.
  const bare = (t: string) => t.replace(/[\s+]/g, "").toLowerCase();
  if (quoted && id && label && (action.do === "key" ? !bare(label).includes(bare(id)) : label !== id)) return `${verb} ${quoted} (${id})${value}`;
  return `${verb} ${quoted || id || "it"}${value}`;
}

/**
 * The hand-over of a refused write: what the agent tells the user, and which control the user presses. With writes
 * off the agent prepares and the user saves. On a screen the user sees they press it there, so the agent stops and
 * asks; on one they do not see (a hidden window, a headless browser, DIAG) the agent gives them what it prepared, to
 * enter in their own SAP, and then leaves (LEAVE_UNSAVED) so the lock is released. `stop`: only a named write on a
 * screen that may be open for change stops the agent (SAP-162: in bench P2P-06 "stop and ask" on a tab only not known
 * to be safe stopped agents one tab away from the answer); elsewhere the user is asked and the agent goes on.
 */
const capital = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
const handover = (step: string, seenIn?: "window" | "tab", stop = true) =>
  seenIn ? `${stop ? "stop and ask" : "ask"} the user to ${step} in their SAP ${seenIn}; say what you prepared.` : `tell the user what you prepared (the values), so they can enter it in their own SAP and ${step}.`;

/**
 * With writes off, the agent prepares and the user saves: a write refused on a screen the user can see stays
 * there for the user, who presses the button themselves. The lock is held until they save or leave (the
 * reason for LEAVE_UNSAVED), so the text says how to release it when the user will not save.
 */
export function handoff(surface: boolean | "fiori" | "webdynpro", seenIn?: "window" | "tab", closePopup?: string, unsure = false, step = "press the button"): string {
  const fiori = surface === true || surface === "fiori";
  const page = fiori || surface === "webdynpro";
  // With a popup open SAP takes no /n: the popup is closed first (its Cancel), then the transaction left.
  const leave = closePopup ? `: ${closePopup}, then leave without saving ({"do":"okcode","value":"/n"})` : fiori ? ' with "Discard Draft" for a draft you created, else Back' : surface === "webdynpro" ? " with the app's Cancel" : ' by leaving without saving: {"do":"okcode","value":"/n"}';
  const seen = seenIn ?? (page ? "tab" : "window");
  const after = `The document stays locked until they save or leave. Afterwards look again to read SAP's answer. If the user will not save it, release the lock${leave}.`;
  // Not known to write (`unsure`): the way that only reads or moves stays open (UNSURE), so nothing stops the agent here.
  // With a popup open, UNSURE's controls (a tab, Back) are not there: the way on is the popup's Cancel (bench REP-03).
  const goOn = closePopup ? ` To go on without it, ${closePopup}.` : "";
  if (unsure) return `If it is the step the task needs, ${handover(step, seen, false)} Do not retry it or discard input on this ${page ? "page" : "screen"}.${goOn} ${after}`;
  return `It is left for the user: ${handover(step, seen)} Stay on this ${page ? "page" : "screen"}: do not leave, discard, retry or look for another way. ${after}`;
}

/**
 * Where the user sees this session, so a write refused there is left on the screen for them (`handoff`): their SAP GUI
 * window (by scripting or the network reader, which drives the same window), or a tab in their Chrome or in a SAP
 * window that shows. Undefined for a tab of a headless SAP window (`headless`): nobody sees it. What the server and
 * the SDK pass to `decide` as `visible`.
 */
export const userSees = (s: SessionInfo, headless: boolean): "window" | "tab" | undefined => (s.surface === "sapgui" ? "window" : headless ? undefined : "tab");

/** LEAVE_UNSAVED for a Web Dynpro app: no command field there; the app's Cancel leaves its edit mode without saving. */
export const LEAVE_UNSAVED_WEBDYNPRO =
  "Preserve pre-existing edits. If you are unsure what leaving would discard, stay on the page and ask the user. Use the app's Cancel (it leaves edit mode without saving) or a popup's Cancel or No only if any input lost is your own and disposable.";

export type Verdict = { run: true } | { run: false; refused: string };

/**
 * A commit only because the server cannot tell what the action does, not because anything says it writes:
 * the surfaces word it "so what it does is unknown" (a key with no button, a menu entry or an id the
 * server could not read).
 */
export function unknownEffect(assessment: Assessment): boolean {
  return assessment.risk === "commit" && !assessment.closes && /so what it does is unknown/.test(assessment.reason);
}

/** A commit only because nothing says the action is safe ("is not known to be safe"), not because it saves. */
const unclassified = (assessment: Assessment): boolean => /not known to be safe/.test(assessment.reason);

/**
 * A write only because nothing says the control is safe (a dialog's OK, "Add Row", a toggle): no word, id, key or
 * handler says it saves, it ends no logon, and it does not go on with work the server did not start (a debugger step
 * of the user's, who may have pressed Save before the breakpoint). With writes on, a batch goes on past one when SAP
 * showed nothing after it and it stayed on its screen (batch-runner.ts `runBatch`, SAP-90). It changes no verdict: with writes off it is refused as before.
 */
export function merelyUnknown(assessment: Assessment): boolean {
  return assessment.risk === "commit" && !assessment.closes && !assessment.refusal && unclassified(assessment) && !/did not send/.test(assessment.reason);
}

/**
 * The step a person does for an action refused only because writes are off (SAP-224: a replay or test that reaches
 * its write ends PREPARED there): `press "Save" (key 11)`. Only for a write the server knows, or one only not known to
 * be safe that the recording marked as its write (`marked`). Undefined for every other refusal: a list, the system, an
 * action the server cannot judge, no write to save, an address that writes, writes on. Text only: the verdict is
 * decide's, unchanged.
 */
export function preparedStep(policy: Policy, action: Action, assessment: Assessment, marked = false): string | undefined {
  // An address that writes (an "open" whose URL carries a function code) is no control to hand over: it stays a refusal.
  if (policy.write === "on" || action.do === "open" || assessment.risk !== "commit" || assessment.closes || assessment.refusal || unknownEffect(assessment)) return undefined;
  if (!marked && (unclassified(assessment) || /is not a key the server knows/.test(assessment.reason))) return undefined;
  // Refused now, and run with writes on: the refusal is the write setting's alone.
  if (decide(policy, action, assessment).run || !decide(onListed({ ...policy, write: "on" }), action, assessment).run) return undefined;
  return stepOf(action, assessment);
}

/**
 * Said for an action refused only because nothing says it is safe (bench P2P-06: a tab strip's select was refused, and
 * "do not look for another way" stopped an agent whose tab was one press away). Every other action is judged on its own.
 */
export const UNSURE = "To only move or read (another tab, view or list), use a control for that (a tab, Back, Display); each is judged on its own.";

/**
 * What the server does with an assessed action under the policy. `surface`: a Fiori or Web Dynpro app (true: Fiori,
 * the older form of the flag). `visible`: where the user sees this session (their SAP GUI "window" or a browser "tab"),
 * so a refused write is left on the screen for them (`handoff`); otherwise (a headless window, a replay's own
 * step) the agent is told to leave as before. The server and the SDK say it with `userSees`. With SAP_WRITE_SYSTEMS set, pass the session's policy (policyOn): any
 * other runs no write.
 * @experimental
 */
export function decide(given: Policy, action: Action, assessment: Assessment, again = false, surface: boolean | "fiori" | "webdynpro" = false, visible?: "window" | "tab"): Verdict {
  // With SAP_WRITE_SYSTEMS, the policy of the session (policyOn); any other is judged as writes off.
  const policy = scoped(given, assessment);
  const fiori = surface === true || surface === "fiori";
  const wda = surface === "webdynpro";
  const field = commandFieldRefusal(action);
  if (field) return { run: false, refused: field };
  // An app opened by its title: the lists judge the intent it stands for (asJudged), as the act opens that one.
  // An open that may go on to a Web Dynpro application of that name (`orApp`): the lists judge that one too.
  // A code alone the surface read as a function code of the screen (SAP-211): SAP_BLOCK_TCODES only (judgedListRefusal).
  const refusal = judgedListRefusal(policy, asJudged(action, assessment), assessment) ?? (assessment.orApp && action.do === "open" ? listRefusal(policy, { ...action, app: assessment.orApp }) : undefined);
  if (refusal) return { run: false, refused: refusal };
  // Ending the logon is its own risk: not a write, yet it cannot be undone by the agent (every session and
  // its unsaved input is gone, and only the user can log on again). Refused unless the user allowed it.
  if (assessment.closes) {
    if (policy.allowLogoff) return { run: true };
    // "/IWFND/MAINT_SERVICE" without "/n": the agent meant the transaction; SAP reads "/i" first.
    const t = action.do === "okcode" ? tcodeOf(action) : undefined;
    const instead = t?.startsWith("/I") ? `To open transaction ${t}, write /n before it: {"do":"okcode","value":"/n${t}"}` : wda
        ? 'To leave the app, open another one: {"do":"open","app":"/NS/APP"}'
        : 'To leave a transaction, use {"do":"okcode","value":"/n"}';
    return {
      run: false,
      refused: `this action ends SAP sessions or the logon (${assessment.reason}): every session of the user and its unsaved data would be gone, and only the user can log on again. ${instead}. The user can allow logging off with SAP_ALLOW_LOGOFF=on.`,
    };
  }
  if (policy.write === "on") return { run: true };
  const only = policy.writesOnlyOn;
  const how = policy.confirmRemoved ? CONFIRM_REMOVED : only ? `SAP_WRITE_SYSTEMS allows writes only on ${only.systems.join(", ")}; only the user can change it.` : "Only the user can allow writes (SAP_WRITE=on).";
  const off = only ? `writes are off on ${only.here}` : "writes are off";
  // No write for the user to save (/h starts the debugger, a step of a non-exclusive debugger): the surface's own
  // refusal, not the hand-off; whatever risk the assessment says.
  if (assessment.refusal) return { run: false, refused: `${assessment.refusal} ${only ? `Writes are off on ${only.here}. ` : ""}${how}` };
  if (assessment.risk !== "commit") return { run: true };
  // The server could not tell what the action does (a key with no button, an id the view does not show):
  // no write was meant, and one the server can read may well run. Said so, not as a write to give up on.
  if (unknownEffect(assessment))
    return {
      run: false,
      refused: `nothing was sent: ${assessment.reason}, and with writes off only what the server can judge runs. Look at the screen again (sap_look) and use the id of the button, link or row you mean as it shows it, or a key that has a button there; navigation and display functions it can read run with writes off. ${how}`,
    };
  // A popup is open: SAP takes no command (not /n) and no Back until it is closed (bench REP-03, REP-07: told to
  // leave with /n, agents looped on a popup that refused it). The way out is the popup's own Cancel.
  const popup = !fiori && !wda && assessment.popup !== undefined;
  const close = `close the popup${assessment.popup ? ` "${assessment.popup.slice(0, 60)}"` : ""} first (Cancel/Escape)`;
  // A key the server does not know may be no step the task needs (a slip): said as for a function not known to be safe.
  const unsure = unclassified(assessment) || /is not a key the server knows/.test(assessment.reason);
  // Every refusal of a write hands it over: what to tell the user and the control they press (stepOf). A write the
  // server knows is the user's step; one only not known to be safe is theirs if it is the step the task needs.
  const step = stepOf(action, assessment, !!visible);
  const head = `this action may write to SAP (${assessment.reason}) and ${off}.`;
  const confirmNote = policy.confirmRemoved ? ` ${CONFIRM_REMOVED}` : "";
  // Nothing is open for change here (Assessment.editing false: a display screen, a list, a selection screen, a value
  // help over one, a Fiori page with no draft): no lock to release, nothing the user saves. Field test 2026-12-12 (F8):
  // the lock and save text on XD03's value help, SUIM or the App Finder misled agents. Text only: the verdict is the same.
  if (assessment.editing === false) return { run: false, refused: idleRefusal(assessment, { fiori, wda, popup, unsure, visible, again, how, step, confirmNote, off }) };
  // A function only not known to be safe, with a way round it (a view button in change mode: switch to display
  // first): said in place of the handoff, which is for a write the user saves.
  if (visible && unsure && assessment.instead) return { run: false, refused: `${head} ${assessment.instead} Otherwise ${handover(step, visible, false)} ${how}` };
  const mine = unsure ? "If it is the step the task needs, " : "This step is left to the user: ";
  if (visible && again && unsure)
    return {
      run: false,
      refused: `${head} ${UNSURE} ${mine}${handover(step, visible, false)} Do not retry it.${popup ? ` To go on without it, ${close}.` : ""} If they will not save it, ${popup ? `${close}, then /n` : fiori ? '"Discard Draft" for your own draft, else Back' : wda ? "the app's Cancel" : "/n"} releases the lock.${confirmNote}`,
    };
  if (visible && again)
    return {
      run: false,
      refused: `${head} ${mine}${handover(step, visible)} Stay on this ${fiori || wda ? "page" : popup ? "popup" : "screen"}; do not retry. If they will not save it, ${popup ? `${close}, then /n` : fiori ? '"Discard Draft" for your own draft, else Back' : wda ? "the app's Cancel" : "/n"} releases the lock.${confirmNote}`,
    };
  if (visible) return { run: false, refused: `${head} ${unsure ? `${UNSURE} ` : ""}${handoff(surface, visible, popup ? close : undefined, unsure, step)} ${how}` };
  // The second refusal in a session says the rule in one line: the agent has read the whole text once
  // (600 characters on every refusal, live 2026-11-23).
  if (again)
    return {
      run: false,
      refused: popup
        ? `${head} ${mine}${handover(step)} Do not retry. To go on without it, ${close}.${confirmNote}`
        : `${head} ${unsure ? `${assessment.instead ?? UNSURE} If it is the step the task needs, ${handover(step)}` : capital(handover(step))} Preserve pre-existing edits${fiori ? " and drafts" : ""}. Discard only your own disposable input (${fiori ? '"Discard Draft" for your own draft, else #Shell-home' : wda ? "the app's Cancel" : "/n"}). If unsure, stay and ask.${confirmNote}`,
    };
  const tell = unsure ? `${assessment.instead ?? UNSURE} ${mine}${handover(step)}` : `${mine}${handover(step)} Do not look for another way.`;
  if (popup) return { run: false, refused: `${head} ${tell} To go on without it, ${close}; preserve input that was there before you. ${how}` };
  return { run: false, refused: `${head} ${tell} ${fiori ? LEAVE_UNSAVED_FIORI : wda ? LEAVE_UNSAVED_WEBDYNPRO : LEAVE_UNSAVED} ${how}` };
}

/**
 * The refusal of a write with writes off where nothing is open for change (Assessment.editing false): what the screen
 * is, why the action was judged a write, and the hand-over (the control the user presses). No lock, no Save, no leaving.
 */
function idleRefusal(
  assessment: Assessment,
  o: { fiori: boolean; wda: boolean; popup: boolean; unsure: boolean; visible?: "window" | "tab" | undefined; again: boolean; how: string; step: string; confirmNote: string; off: string },
): string {
  const where = o.fiori ? "No draft is open on this page, so nothing is locked." : `Nothing on this ${o.wda ? "page" : "screen"}${o.popup ? " behind the popup" : ""} is open for change, so nothing is locked.`;
  // A popup takes no Back and no command until it is closed (decide's `close`).
  const close = o.popup ? `close the popup${assessment.popup ? ` "${assessment.popup.slice(0, 60)}"` : ""} (Cancel/Escape)` : "";
  const head = `this action may write to SAP (${assessment.reason}) and ${o.off}. ${where}`;
  const mine = o.unsure ? "If it is the step the task needs, " : "This step is left to the user: ";
  if (o.again) return `${head} ${mine}${handover(o.step, o.visible, false)} Do not retry it${close ? `; to go on without it, ${close}` : ""}; actions that only read still run.${o.confirmNote}`;
  const way = o.unsure ? `${assessment.instead ?? UNSURE} ` : "";
  // Nothing is locked or prepared here, so a read misjudged as a write leaves the reads open (bench P2P-06).
  const after = o.unsure ? "" : ` Do not retry it; actions that only read${close ? "" : " (Display, Back, another tab or list)"} still run.`;
  const leave = !close ? "" : o.unsure ? ` To leave it, ${close}.` : ` If they will not do it, ${close}.`;
  return `${head} ${way}${mine}${handover(o.step, o.visible, false)}${after}${leave} ${o.how}`;
}

/**
 * The guard on an OData read (SAP-49, core/odata.ts), for the SDK only, never an MCP tool. It runs only what assess
 * found to be a read, with writes on or off: SAP_WRITE and SAP_WRITE_SYSTEMS change nothing here, as no request that
 * may write is sent on any system. Also only on a Web GUI or Fiori tab that SAP_ALLOW_SYSTEMS allows, at the tab's own
 * origin (so SAP_ALLOW_ORIGINS holds too), in the client the session shows. The transaction lists do not apply: a
 * service is no transaction. `metadata`: refused only for want of the service's $metadata, every other rule passed.
 */
export function decideOData(policy: Policy, s: Partial<SessionInfo>, req: ODataRequest, assessment: ODataAssessment): Verdict & { metadata?: true } {
  const no = (refused: string): Verdict => ({ run: false, refused });
  const notRead = (a: ODataAssessment) => `${a.reason}. OData reads are GET only, with writes on or off.`;
  if (!assessment.read && !assessment.metadata) return no(notRead(assessment));
  if (s.surface !== "webgui" && s.surface !== "fiori") return no(`OData is read through a Web GUI or Fiori tab, and this session is ${s.surface ?? "neither"}: connect to such a tab of the same system`);
  if (s.logon) return no("the tab shows SAP's logon page: log on in the tab, then call again");
  const system = systemRefusal(policy, s);
  if (system) return no(system);
  const tab = originOf(s);
  if (!tab) return no("the tab's address is not known, so the origin cannot be checked: look at the session again");
  if (req.origin !== tab) return no(`${req.origin ?? "that address"} is not the tab's origin (${tab}): only the tab's own origin is read, with its logon. Give the service as a path`);
  for (const [k, v] of req.query) {
    if (k.toLowerCase() !== "sap-client") continue;
    if (!s.client?.trim()) return no("the session shows no client, so sap-client cannot be checked: leave it out");
    if (v.trim() !== s.client.trim()) return no(`sap-client=${v} is not the session's client (${s.client}): a read stays in the client the session shows. Leave sap-client out`);
  }
  // Only the service's $metadata is missing (assessOData `metadata`): the caller reads it, then asks again.
  if (!assessment.read) return { ...no(notRead(assessment)), ...(assessment.metadata ? { metadata: true as const } : {}) };
  return { run: true };
}

/**
 * The destructiveHint of the tools that act: true when a write or a log off can run (SAP_WRITE=on, the
 * default, or SAP_ALLOW_LOGOFF=on); under off every write is refused. The client's tool approval is then
 * the question before a write: clients such as Codex ask before each call of a tool marked destructive.
 */
export function mayDestroy(policy: Policy): boolean {
  return policy.write === "on" || policy.allowLogoff === true;
}

/**
 * The action as the guard judged it: with the id its control was read as
 * (`Assessment.resolved`) when the action's id named that control only
 * nearly, with the intent an app's title stood for (`Assessment.app`), and with a toolbar button named by its
 * text as its function code (`Assessment.button`).
 * Every caller of `decide` acts with this, so the control or app acted on
 * is the one judged.
 */
export function asJudged<A extends Action>(action: A, assessment: Assessment): A {
  let a = assessment.app && action.do === "open" && assessment.app !== action.app ? { ...action, app: assessment.app } : action;
  if (assessment.button && action.do === "toolbar" && assessment.button !== action.button) a = { ...a, button: assessment.button };
  if (assessment.resolved && assessment.resolved !== a.id) a = { ...a, id: assessment.resolved };
  if (assessment.orApp && action.do === "open") {
    // A new object of its own: the intent goes with this judged action only, never with one the agent wrote.
    a = Object.freeze({ ...a });
    OR_APP.set(a, assessment.orApp);
  }
  return a;
}

/**
 * The judged open `action` as the clean start of a replay (record/replay/start.ts): Fiori reloads the tab at the app's address,
 * so filters, tokens and apps the launchpad kept are gone. Marked here, on a judged action only, never by what an agent
 * wrote; the address is the one the guard judged.
 */
export function asFresh<A extends Action>(action: A): A {
  const a = { ...action };
  const or = OR_APP.get(action);
  if (or) OR_APP.set(a, or);
  Object.freeze(a);
  FRESH.add(a);
  return a;
}
const FRESH = new WeakSet<Action>();
export const isFresh = (action: Action): boolean => FRESH.has(action);

/** The Shell-startWDA intent a judged open goes to when SAP says its name is no transaction (`Assessment.orApp`). */
const OR_APP = new WeakMap<Action, string>();

/** The intent the judged open `action` (from `asJudged`) goes to when SAP says its name is no transaction; else undefined. */
export const orAppOf = (action: Action): string | undefined => OR_APP.get(action);
