// The extension's own scripts in a page: what it shows (a logon page, a logged-on page), and typing into its fields.

import { sleep } from "./util.js";

// Runs in the page: what it shows. Never returns a field's value.
const PROBE = `(() => {
  const vis = (e) => !!e && !!(e.offsetWidth || e.offsetHeight || e.getClientRects().length);
  const q = (s) => [...document.querySelectorAll(s)].filter(vis);
  const text = (e) => (e.innerText || e.textContent || "").replace(/\\s+/g, " ").trim();
  const loaded = document.readyState === "complete";
  const host = location.hostname;
  // Chrome's own error page (no such host, a certificate warning, a blocked address): what to do depends on
  // the navigation's error code (watch), so it is a plain page here, as for every other use of the probe.
  if (location.protocol === "chrome-error:") return { kind: "page", host, mark: false, title: document.title, chromeError: true };
  const mark = document.documentElement.hasAttribute("data-sap-ui-automation-submitted");
  const user = q('input[name="sap-user"], input#sap-user, input[name="j_username"], #USERNAME_FIELD-inner')[0];
  const pw = q('input[name="sap-password"], input#sap-password, input[type="password"]');
  const newPw = q('input[name*="passwordnew" i], input[name*="password-new" i], input[name*="newpassword" i], input[id*="passwordnew" i], input[id*="NEW_PASSWORD" i]');
  // SAP's error, never its warnings: Web GUI warns about plain HTTP on every logon page.
  let message = "";
  for (const e of q('.lsMessageBar--typeError, #LOGIN_ERROR_BLOCK, [id^="LOGIN_MESSAGE"], .urMsgBarErr, .sapMMsgStripError, [role="alert"]')) {
    const t = text(e.querySelector('[id$="-txt"]') || e);
    if (t && t.length < 400) { message = t; break; }
  }
  const body = text(document.body || document.documentElement).slice(0, 4000);
  if (newPw.length || (pw.length > 1 && /new password|neues kennwort|change.*password|kennwort.*ändern/i.test(body))) return { kind: "password_change", host, mark, message };
  const radios = q('input[type="radio"]');
  if (document.querySelector("#SESSION_QUERY_CONTINUE_BUTTON") || (radios.length && /already logged on|bereits angemeldet|multiple logon|mehrfachanmeldung/i.test(body))) return { kind: "multi", host, mark };
  if (user && pw.length) return { kind: "logon", host, mark, loaded, message, client: !!q('input[name="sap-client"]:not([readonly])')[0] };
  if (pw.length) return { kind: "password_form", host, mark, loaded };
  if (!loaded) return { kind: "loading", host, mark };
  // SAP's error page ("500 Internal Server Error", then why: "Log on with a dialog user").
  const h1 = document.querySelector("h1");
  const head = h1 ? text(h1) : "";
  if (/^[45]\d\d\b/.test(head) || /application server error/i.test(document.title)) {
    const why = body.replace(head, "").replace(/Server time:.*$/i, "").replace(/©.*$/, "").trim().slice(0, 200);
    return { kind: "sap_error", host, mark, message: why || head };
  }
  // This runs in an isolated world: the page's own scripts are not visible, only its document.
  const app = !!document.querySelector("#ToolbarOkCode, #shell-header, #shell-hdr, [id^='shell-header'], .sapUshellShellHead, .sapUshellShellHeader, .sapUshellShell, #shellLayout, [id^=M0], #webguiPage0");
  return { kind: app ? "app" : "page", host, mark, title: document.title };
})()`;

// Who is logged on, where the launchpad says it; else the address's client. Runs in the page's own world
// (the launchpad's API lives there), so only ever used to pick an open tab, never to decide where to type.
export const SESSION = `(() => {
  let session = { user: "", client: new URLSearchParams(location.search).get("sap-client") || "" };
  try {
    const c = window.sap && window.sap.ushell && window.sap.ushell.Container;
    if (c) {
      const u = c.getUser && c.getUser();
      const s = c.getLogonSystem && c.getLogonSystem();
      session = { user: u && u.getId ? String(u.getId()).toUpperCase() : "", client: (s && s.getClient && String(s.getClient())) || session.client };
    }
  } catch {}
  return session;
})()`;

// SAP asks whether to end the user's other logons, and the user said to keep them.
export const KEEP_OTHER_LOGONS = `(() => {
  const vis = (e) => !!e && !!(e.offsetWidth || e.offsetHeight || e.getClientRects().length);
  const label = (r) => ((r.labels && r.labels[0] && r.labels[0].innerText) || (r.closest("label,tr,div") || {}).innerText || "").replace(/\\s+/g, " ");
  const keep = [...document.querySelectorAll('input[type="radio"]')].filter(vis).find((r) => /without ending|ohne .*beenden/i.test(label(r)));
  if (!keep) return false;
  keep.click();
  const go = document.querySelector("#SESSION_QUERY_CONTINUE_BUTTON") || [...document.querySelectorAll('button, [role="button"], input[type="submit"]')].filter(vis).find((b) => /continue|weiter/i.test(b.innerText || b.value || ""));
  if (!go) return false;
  go.click();
  return true;
})()`;

// Empties every password field: run before a logon tab goes back to the server, and when the page is left
// (a page kept in the back/forward cache keeps no password either).
export const CLEAR_PASSWORDS = `(() => {
  const clear = () => { for (const e of document.querySelectorAll('input[type="password"], input[name="sap-password"]')) e.value = ""; };
  clear();
  addEventListener("pagehide", clear, { capture: true });
  return true;
})()`;

// Focuses a field of the system's own page, in the top frame, and says whether the keys will go there.
// The logon page's fields are emptied if it is left (the back/forward cache keeps no password).
export const CLEAR_PASSWORDS_ON_LEAVE = `(addEventListener("pagehide", () => { for (const e of document.querySelectorAll('input[type="password"]')) e.value = ""; }, { capture: true }), true)`;

const FOCUS = (selector, host, https) => `(() => {
  if (location.hostname !== ${JSON.stringify(host)} || window.top !== window) return false;
  if (${https ? "true" : "false"} && location.protocol !== "https:") return false;
  const e = [...document.querySelectorAll(${JSON.stringify(selector)})].find((x) => x.offsetWidth || x.offsetHeight);
  if (!e) return false;
  e.removeAttribute("readonly");
  e.focus();
  e.select && e.select();
  return document.activeElement === e && document.hasFocus();
})()`;

// The logon language: the launchpad's list, or Web GUI's hidden field (its list only shows it).
export const SET_LANGUAGE = (lang) => `(() => {
  const want = ${JSON.stringify(lang)}.toUpperCase();
  const sel = document.querySelector('#LANGUAGE_SELECT, select[name="sap-language"]');
  if (sel) {
    const o = [...sel.options].find((x) => x.value.toUpperCase() === want || x.text.toUpperCase().startsWith(want + " "));
    if (!o) return false;
    sel.value = o.value;
    sel.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  }
  const hidden = document.querySelector('input[name="sap-language"]');
  if (hidden) { hidden.value = want; return true; }
  return false;
})()`;

export const SUBMIT = `(() => {
  document.documentElement.setAttribute("data-sap-ui-automation-submitted", "");
  const vis = (e) => !!e && !!(e.offsetWidth || e.offsetHeight || e.getClientRects().length);
  const b = document.querySelector("#LOGON_BUTTON, #LOGIN_LINK") || [...document.querySelectorAll('button[type="submit"], input[type="submit"], [role="button"]')].filter(vis).find((x) => /log ?on|log ?in|anmelden|sign in/i.test(x.innerText || x.value || x.title || ""));
  if (b) { b.click(); return "button"; }
  const f = (document.querySelector('input[name="sap-password"]') || {}).form;
  if (f) { f.requestSubmit ? f.requestSubmit() : f.submit(); return "form"; }
  return "";
})()`;

// Runs a script of the extension in the tab's top frame, in an isolated world: it sees the page's document
// but not the page's scripts, which therefore cannot change what it does (patch focus(), querySelector...).
export async function evalIn(tabId, expression) {
  const tree = await chrome.debugger.sendCommand({ tabId }, "Page.getFrameTree");
  const frameId = tree && tree.frameTree && tree.frameTree.frame && tree.frameTree.frame.id;
  const world = await chrome.debugger.sendCommand({ tabId }, "Page.createIsolatedWorld", { frameId, worldName: "sap-ui-automation", grantUniveralAccess: false });
  const r = await chrome.debugger.sendCommand({ tabId }, "Runtime.evaluate", { expression, contextId: world.executionContextId, returnByValue: true, awaitPromise: false });
  if (r && r.exceptionDetails) throw new Error("script failed");
  return r && r.result ? r.result.value : undefined;
}

// The same in the page's own world: only for reading what the page's scripts know (SESSION).
export async function evalInPage(tabId, expression) {
  const r = await chrome.debugger.sendCommand({ tabId }, "Runtime.evaluate", { expression, returnByValue: true, awaitPromise: false });
  if (r && r.exceptionDetails) throw new Error("script failed");
  return r && r.result ? r.result.value : undefined;
}

export async function probe(tabId) {
  try {
    return (await evalIn(tabId, PROBE)) || { kind: "loading" };
  } catch {
    return { kind: "loading", unreadable: true }; // between two documents, or not attached
  }
}

// Types into a field of the system's page: only after the extension's own script focused it there.
export async function typeInto(tabId, selector, value, host, https = false) {
  if (!(await evalIn(tabId, FOCUS(selector, host, https)))) return false;
  await chrome.debugger.sendCommand({ tabId }, "Input.insertText", { text: value });
  return true;
}

// Probes the tab every half second until `pick` returns a state, or the time is up ({ kind: "timeout" }).
export async function watch(tabId, ms, pick) {
  const end = Date.now() + ms;
  let last = { kind: "loading" };
  while (Date.now() < end) {
    // Chrome could not connect to the address (no such host, nothing listening, no route): no answer will come.
    // Any other error page (a certificate warning, an address blocked by policy) waits for the user in the tab.
    const nav = navErrors.get(tabId);
    if (nav && nav.failed) return { kind: "unreachable", error: nav.error };
    last = await probe(tabId);
    if (last.chromeError && nav && cannotConnect(nav.error)) return { kind: "unreachable", error: nav.error };
    const r = pick(last);
    if (r) return r;
    await sleep(500);
  }
  return { ...last, kind: "timeout", was: last.kind };
}

export const LOGON_SELECTORS = {
  user: 'input[name="sap-user"], input#sap-user, input[name="j_username"], #USERNAME_FIELD-inner',
  password: 'input[name="sap-password"], input#sap-password, input[type="password"]',
  client: 'input[name="sap-client"], #CLIENT_FIELD-inner',
};

// A logon tab's page that Chrome could not load, from the tab's own debugger events: tab id -> { failed
// (Chrome could not connect: cannotConnect), error ("net::ERR_NAME_NOT_RESOLVED"), byRequest (document request id -> error) }.
export const navErrors = new Map();

// Errors where nothing can load: the address or the network is wrong. Others (a certificate warning, an address
// blocked by policy, a load the user stopped, an HTTP error status without a page) leave the tab to the user.
const CANNOT_CONNECT = /^net::ERR_(NAME_NOT_RESOLVED|NAME_RESOLUTION_FAILED|CONNECTION_(REFUSED|RESET|CLOSED|TIMED_OUT|FAILED)|ADDRESS_UNREACHABLE|INTERNET_DISCONNECTED|TIMED_OUT|NETWORK_ACCESS_DENIED|NETWORK_CHANGED|PROXY_CONNECTION_FAILED)$/;
export const cannotConnect = (error) => CANNOT_CONNECT.test(error || "");

export function noteNavError(tabId, method, params) {
  const n = navErrors.get(tabId) || { failed: false, error: "", byRequest: new Map() };
  if (method === "Network.loadingFailed" && params.type === "Document" && !params.canceled && params.errorText) {
    n.byRequest.set(params.requestId, params.errorText);
    if (n.byRequest.size > 20) n.byRequest.delete(n.byRequest.keys().next().value);
  } else if (method === "Page.frameNavigated" && params.frame && !params.frame.parentId) {
    // The main frame committed Chrome's error page in place of the system's (its loader is the failed document request).
    if (!params.frame.unreachableUrl) return;
    n.error = n.byRequest.get(params.frame.loaderId) || [...n.byRequest.values()].pop() || n.error;
    n.failed = cannotConnect(n.error);
  } else return;
  navErrors.set(tabId, n);
}
