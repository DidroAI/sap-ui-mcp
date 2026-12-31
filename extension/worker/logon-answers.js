// Why a logon stopped: SAP's message read, what the agent is told, and what stands until the user acts.

import { rpcError } from "./util.js";
import { hostOfUrl, getSystems, putSystems } from "./systems.js";

export const LOGON_TIMEOUT_MS = 60000;

// Why a logon stopped. The relay's error carries it as `reason`; the side panel shows it in the system's row.
//   not_registered, paused, password_unreadable: before anything is opened;
//   wrong_password, user_locked, refused: SAP's logon page answered with this message;
//   password_change: SAP asks for a new password; multiple_logon: SAP asks about the user's other logons;
//   identity_provider: an identity provider waits for the user; sap_error: SAP answered with its error page; page_changed: SAP's logon page has no field
//   the extension knows; unreachable: Chrome could not load the system's page (no such host, nothing listening); timeout: SAP did not answer in time.
// An error with `held` repeats an earlier answer of SAP that stands (heldIssue): nothing was opened or typed.
export function logonError(reason, message, extra = {}) {
  const e = rpcError(message);
  e.reason = reason;
  Object.assign(e, extra);
  return e;
}

// What SAP's message on its logon page means. English and German, the two languages of SAP's own texts.
export function refusalOf(message) {
  const m = String(message || "");
  if (/\block|gesperrt|too many failed|zu viele/i.test(m)) return "user_locked";
  if (/(password|kennwort).{0,40}(expired|abgelaufen|no longer valid|nicht mehr gültig)|(change|ändern).{0,20}(password|kennwort)/i.test(m)) return "password_change";
  if (/(password|kennwort|name|user|benutzer).{0,60}(incorrect|not correct|wrong|invalid|falsch|nicht korrekt|ungültig)/i.test(m)) return "wrong_password";
  return "refused";
}

// The agent's next step, per reason: it says what to tell the user; never "give me the password".
export function agentText(reason, sys, sapMessage = "", extra = {}) {
  const who = sys ? `${sys.user || "the user"} on ${sys.name}` : "";
  const said = sapMessage ? ` SAP says: "${sapMessage}".` : "";
  switch (reason) {
    case "paused":
      return "The user stopped sharing with Cancel on Chrome's debugging bar. Ask them to click Share again in the extension's side panel (the SAP UI MCP icon in Chrome's toolbar), then call sap_logon again.";
    case "password_unreadable":
      return `The saved password of ${sys.name} could not be read${sys.passwordIn === "keychain" ? " from the keychain" : ""}. Ask the user to open the extension's side panel, edit ${sys.name} and save its password again.`;
    case "wrong_password":
      return `SAP refused the user name or password for ${who}.${said} The extension will not try this password again, so that the user is not locked. Ask the user to update the password of ${sys.name} in the extension's side panel (Edit), or to log on in the tab themselves. Do not ask for the password.`;
    case "user_locked":
      return `SAP says ${sys.user || "the user"} is locked on ${sys.name}.${said} Ask the user to have it unlocked (their SAP administrator, transaction SU01), then to click Try again in the extension's side panel. Do not retry.`;
    case "password_change":
      return `SAP asks ${who} for a new password. Ask the user to change it in the tab that is now in front, then to save the new password in the extension's side panel (Edit ${sys.name}). Do not retry before that.`;
    case "multiple_logon":
      return `${sys.user || "The user"} is already logged on to ${sys.name} elsewhere, and SAP asks whether to end those other logons. Ask the user what they want: they can answer in the tab that is now in front, or tell you to keep the other logons; then call sap_logon again with otherLogons: "keep". Never end the user's other logons yourself.`;
    case "identity_provider":
      return `${sys.name} sends the browser to ${extra.host || "an identity provider"} to sign in, which the extension does not do. Ask the user to sign in in the tab that is now in front, then call sap_sessions.`;
    case "page_changed":
      return `The logon page of ${sys.name} has no ${extra.field || "field"} the extension knows, so it did not log on. Ask the user to log on in the tab that is now in front, then call sap_sessions.`;
    case "sap_error":
      return /dialog user/i.test(sapMessage)
        ? `SAP answered with an error page for ${who}: "${sapMessage}". The saved user is not a dialog user (it may be meant for RFC or background work), so it cannot log on in a browser. Ask the user to save a dialog user for ${sys.name} in the extension's side panel (Edit).`
        : `SAP answered with an error page for ${who}.${said} Tell the user what SAP said; the tab stays open.`;
    case "unreachable":
      return `${sys.name} is not reachable at ${extra.host || hostOfUrl(sys.url)}${sapMessage ? ` (${sapMessage})` : ""}: Chrome could not load its page. Ask the user to check the address (or VPN), or to edit or remove ${sys.name} in the extension's side panel. Do not retry before that.`;
    case "timeout":
      return `${sys.name} did not show SAP within ${Math.round(LOGON_TIMEOUT_MS / 1000)} s (the tab stays open). Check with the user that the system is reachable from this computer (VPN, address), then call sap_logon again.`;
    case "refused":
      return `SAP did not log ${sys.user || "the user"} on to ${sys.name}.${said} Tell the user what SAP said; do not retry with the same settings.`;
    default:
      return sapMessage || "The logon stopped.";
  }
}

// An earlier answer of SAP that stands until the user acts: a refused password until a new one is saved,
// a locked user until the user clicks Log On again. The server never gets past it; the side panel only past a lock.
export function heldIssue(sys, by) {
  const i = sys.logonIssue;
  if (!i) return null;
  if (i.reason === "wrong_password") return i;
  if (i.reason === "user_locked" && by === "server") return i;
  return null;
}

export async function setIssue(id, issue) {
  const list = await getSystems();
  const sys = list.find((x) => x.id === id);
  if (!sys) return;
  if (issue) sys.logonIssue = { reason: issue.reason, message: String(issue.message || "").slice(0, 300), at: Date.now() };
  else if (sys.logonIssue) delete sys.logonIssue;
  else return;
  await putSystems(list);
}
