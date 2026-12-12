/**
 * A connection SAP dropped, and other Windows dialog boxes over a session.
 *
 * When the SAP system restarts or the network drops, SAP GUI shows a Windows
 * dialog box ("Connection to partner '…:3200' broken"), and scripting still
 * answers with the screen from before: an okcode is taken, Enter returns, and
 * nothing reaches SAP (live, 2026-12-08). The host reads the dialog boxes of
 * SAP GUI's process (ps/host-lib.ps1 Box-Facts); this module judges them.
 *
 * - A box that says the connection broke, held by this session or naming its
 *   partner (or naming none): the session is dropped. Every action is refused
 *   at once, the view says so, and sap_sessions marks it.
 * - Any other box held by a window of this session: SAP GUI waits for it, so
 *   actions are refused until the user closes it.
 * - Other boxes (SAP Logon's own, another session's) say nothing about this one.
 */
import type { BoxFacts } from "./facts.js";

/** What SAP GUI writes when a connection broke, in the languages seen most; technical names in any language. */
const BROKEN = [
  /connection to (?:the )?partner\b[^\n]*\b(?:broken|closed|lost|reset|not reached)/i,
  /partner\b[^\n]*\bnot reached/i,
  /verbindung zum partner\b[^\n]*\b(?:unterbrochen|abgebrochen|beendet|nicht erreicht)/i,
  /partner\b[^\n]*\bnicht erreicht/i,
  /connexion (?:au|avec le) partenaire\b[^\n]*\b(?:interrompue|coupée|perdue|rompue)/i,
  /conexión (?:con el|al) (?:interlocutor|socio)\b[^\n]*\b(?:interrumpida|perdida|cortada)/i,
  /\bNIECONN_(?:BROKEN|REFUSED)\b|\bWSAECONN(?:RESET|ABORTED)\b/,
];

export const saysBroken = (box: BoxFacts): boolean => BROKEN.some((r) => r.test(`${box.title}\n${box.text}`));

/** The host a box names as the partner it lost ('10.0.0.5:3200' → 10.0.0.5); "" when it names none. */
export function partnerHost(text: string): string {
  const m = /['"‘’„“”]([^'"‘’„“”\s:]+):[^'"‘’„“”\s]*['"‘’„“”]/.exec(text);
  return m?.[1] ?? "";
}

/** The hosts a connection string names (/H/host, /M/message server), lower case. */
const hosts = (connectionString: string): string[] => [...connectionString.matchAll(/\/[HM]\/([^/]+)/gi)].map((m) => (m[1] ?? "").toLowerCase());

/** Does a box that names a broken partner speak of this connection? Yes when either side cannot tell. Whole hosts: 10.0.0.5 is not 10.0.0.50. */
function samePartner(box: BoxFacts, connectionString: string | undefined): boolean {
  const host = partnerHost(box.text).toLowerCase();
  const named = hosts(connectionString ?? "");
  if (!host || !named.length) return true;
  return named.includes(host);
}

export interface Blocking {
  /** The box's words, on one line: what the agent and the user see. */
  said: string;
  /** It says SAP dropped the connection. */
  dropped: boolean;
}

/** What a box says, on one line and short, with no double quote (it goes inside one). */
function words(box: BoxFacts): string {
  const first = box.text.split("\n").map((l) => l.trim()).find(Boolean) ?? "";
  const s = [box.title.trim(), first].filter(Boolean).join(": ").replace(/\s+/g, " ").replace(/"/g, "'");
  return s.length > 200 ? `${s.slice(0, 199)}…` : s;
}

/**
 * The box that keeps this session from taking input, if any (see the module's comment). `windows`: the session's
 * own windows; a box titled as one of them is that window (a SAP popup, wnd[1]), which scripting answers.
 */
export function blockingBox(all: BoxFacts[] | undefined, connectionString?: string, windows?: { title: string }[]): Blocking | undefined {
  const own = new Set((windows ?? []).map((w) => w.title.trim()).filter(Boolean));
  const boxes = all?.filter((b) => !own.has(b.title.trim()));
  if (!boxes?.length) return undefined;
  const broken = boxes.find((b) => saysBroken(b) && (b.owner === "session" || samePartner(b, connectionString)));
  if (broken) return { said: words(broken), dropped: true };
  const held = boxes.find((b) => b.owner === "session");
  return held ? { said: words(held), dropped: false } : undefined;
}

const DROPPED = "SAP dropped the connection: this session takes no input, and its screen is from before.";
const LOG_ON = "Ask the user to close the message and log on again (input not saved is lost), then call sap_sessions.";
const CLOSE = "Ask the user to read and close it in SAP GUI, then look again.";

/** The error for an action while a box blocks the session. */
export const blockedText = (b: Blocking): string =>
  b.dropped ? `SAP GUI shows "${b.said}". ${DROPPED} Nothing was sent. ${LOG_ON}` : `SAP GUI shows a message over this session: "${b.said}". Nothing was sent: SAP GUI waits for it. ${CLOSE}`;

/** The view's line for it, right below the header. */
export const blockedLine = (b: Blocking): string =>
  b.dropped ? `NOTE SAP GUI shows "${b.said}". ${DROPPED} ${LOG_ON}` : `NOTE SAP GUI shows a message over this session: "${b.said}". Actions wait until it is closed. ${CLOSE}`;

/** The error for a step after which a box blocks the session: it was sent, its outcome is not known. */
export const blockedAfterText = (b: Blocking): string =>
  b.dropped
    ? `SAP GUI shows "${b.said}" after this step. SAP dropped the connection, so the step may not have reached SAP: do not repeat it. ${LOG_ON} Then look whether it took effect.`
    : `SAP GUI shows a message over this session after this step: "${b.said}". What the step did is not known until it is closed. ${CLOSE}`;

/** sap_sessions' title for a blocked session. */
export const blockedTitle = (b: Blocking, title: string | undefined): string =>
  `${title ? `${title} ` : ""}${b.dropped ? "(SAP dropped the connection: the user logs on again)" : `(a message waits: "${b.said}")`}`;
