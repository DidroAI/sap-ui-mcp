// Logging on to a system: a tab of it that is logged on already, or SAP's logon page filled in a new tab.

import { sleep } from "./util.js";
import { getSystems, findSystem, kindOf, tabOfSystem, hostOfUrl, startUrl } from "./systems.js";
import { getConfig } from "./config.js";
import { privateTabs, persistPrivate, invalidateTargets } from "./scope.js";
import { holderOf, reserved } from "./copies.js";
import { withOwnDebugger } from "./attachment.js";
import { scheduleRecompute } from "./sharing.js";
import { readPassword } from "./passwords.js";
import {
  probe,
  evalInPage,
  SESSION,
  navErrors,
  cannotConnect,
  watch,
  typeInto,
  LOGON_SELECTORS,
  evalIn,
  SET_LANGUAGE,
  CLEAR_PASSWORDS_ON_LEAVE,
  SUBMIT,
  KEEP_OTHER_LOGONS,
  CLEAR_PASSWORDS,
} from "./page.js";
import { logonTabs, PASSWORD_KINDS, guardTab } from "./password-pages.js";
import { logonError, agentText, setIssue, heldIssue, LOGON_TIMEOUT_MS, refusalOf } from "./logon-answers.js";
import { noteAgentTab } from "./agent-view.js";

// On a single sign-on system, or one that sends the browser to an identity provider: how long the
// provider's page may stay before the user is asked to sign in there.
const IDP_WAIT_MS = 20000;

// Does a logged-on page fit the system: its client and user, where SAP shows them?
function sameSession(sys, s) {
  if (!s) return true;
  if (sys.client && s.client && s.client !== sys.client) return false;
  if (sys.user && s.user && s.user !== sys.user.toUpperCase()) return false;
  return true;
}

export const logons = new Map(); // system id -> running logon promise

// Opens a system and logs on to it. by: "server" (the relay asked) or "user" (the side panel).
// otherLogons: "keep" when the user said to keep their other logons (SAP's multiple logon question).
// newSession: another session of the system in a new window, even when a tab is logged on already
// (an agent working in several sessions at once). conn: the copy of the server that asked (by "server").
let newSessions = 0;
export async function logonSystem(ref, { by, conn = null, otherLogons = null, newSession = false }) {
  const list = await getSystems();
  const sys = findSystem(list, ref);
  if (!sys) {
    const names = list.map((x) => x.name);
    throw logonError(
      "not_registered",
      names.length
        ? `No system named "${ref}" is registered in the extension. Registered: ${names.join(", ")}. If the user means another system, ask them to open it in Chrome and click Add this SAP page in the extension's side panel. Never ask the user for a password.`
        : "No SAP system is registered in the extension yet. Ask the user to open their SAP system in Chrome and click Add this SAP page in the extension's side panel. Never ask the user for a password.",
    );
  }
  if (by === "server" && (await getConfig()).paused) throw logonError("paused", agentText("paused", sys));
  // One logon a system at a time, but each new session is its own.
  const key = newSession ? `${sys.id}#${++newSessions}` : sys.id;
  // A logon of this system is on its way (typed once, never twice at a time). Its tab is the asking copy's
  // unless another copy holds it: then this copy logs on in a tab of its own once that logon is over.
  if (logons.has(key))
    return logons.get(key).then((r) => (conn && Number.isInteger(r.tabId) && holderOf(r.tabId) && holderOf(r.tabId) !== conn ? logonSystem(ref, { by, conn, otherLogons, newSession }) : r));
  const p = doLogon(sys, by, otherLogons, newSession, conn).finally(() => logons.delete(key));
  logons.set(key, p);
  return p;
}

async function doLogon(sys, by, otherLogons, newSession = false, conn = null) {
  let r;
  try {
    r = await doLogonSteps(sys, by, otherLogons, newSession, conn);
  } catch (e) {
    // What SAP answered stays on the system's row until the user acts on it.
    if (e && !e.held && ["wrong_password", "user_locked", "password_change", "multiple_logon", "identity_provider", "page_changed", "sap_error", "unreachable", "timeout", "refused"].includes(e.reason)) await setIssue(sys.id, { reason: e.reason, message: e.sapMessage || "" });
    if (Number.isInteger(e && e.tabId)) await focusTab(e.tabId);
    throw e;
  }
  // A refused password or a lock stays until that password works again; anything else is over.
  const kept = sys.logonIssue && ["wrong_password", "user_locked"].includes(sys.logonIssue.reason) && r.state !== "logged_on";
  if (!kept) await setIssue(sys.id, null);
  // The agent asked for this system: the side panel names it as where the agent works.
  if (by === "server" && Number.isInteger(r.tabId)) noteAgentTab(r.tabId);
  if (Number.isInteger(r.tabId)) await focusTab(r.tabId);
  // The server names Chrome tabs by their target id ("chrome:<targetId>" sessions).
  try {
    const t = (await chrome.debugger.getTargets()).find((x) => x.tabId === r.tabId && x.type === "page");
    if (t) r.targetId = t.id;
  } catch {}
  return r;
}

async function doLogonSteps(sys, by, otherLogons, newSession = false, conn = null) {
  const base = { system: sys.name, client: sys.client || "", user: sys.user || "" };
  const host = new URL(sys.url).hostname;
  // A page of the system that SAP shows logged on: the launchpad or Easy Access; any page for an "other" system.
  const isApp = (s) => s.host === host && (s.kind === "app" || (s.kind === "page" && (sys.kind || kindOf(sys.url)) === "other"));
  let password = null;
  // Nothing SAP says goes to the agent, the side panel or storage with the password in it.
  const scrub = (m) => {
    let t = String(m || "");
    if (password) {
      for (const form of new Set([password, encodeURIComponent(password), password.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)])) {
        t = t.replace(new RegExp(form.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), "***");
      }
    }
    return t.slice(0, 200);
  };
  const fail = (reason, extra = {}) => {
    if (extra.sapMessage) extra.sapMessage = scrub(extra.sapMessage);
    return logonError(reason, agentText(reason, sys, extra.sapMessage, extra), extra);
  };

  // 1. A tab of this system that SAP shows logged on (same client and user) is the answer. A tab at SAP's
  //    question about other logons is answered there when the user said so. Nothing is ever typed into a
  //    tab the server had: a page it ran scripts in could read the field. A tab another copy of the server
  //    holds is not this copy's: it gets a tab of its own.
  const targets = newSession ? [] : await chrome.debugger.getTargets();
  const mine = (tabId) => !conn || !holderOf(tabId) || holderOf(tabId) === conn;
  const candidates = targets.filter((t) => t.type === "page" && typeof t.tabId === "number" && tabOfSystem(sys, t.url) && !privateTabs.has(t.tabId) && mine(t.tabId));
  let multiTab = null;
  for (const t of candidates) {
    const seen = await withOwnDebugger(t.tabId, async () => {
      const st = await probe(t.tabId);
      return isApp(st) ? { ...st, session: await evalInPage(t.tabId, SESSION).catch(() => null) } : st;
    }).catch(() => ({ kind: "loading" }));
    if (isApp(seen) && sameSession(sys, seen.session)) return { ...base, state: "already", tabId: t.tabId, title: t.title };
    if (!multiTab && seen.kind === "multi" && seen.host === host) multiTab = t.tabId;
  }

  // 2. Nothing is typed again after SAP refused it.
  const held = heldIssue(sys, by);
  if (held) throw logonError(held.reason, agentText(held.reason, sys, held.message), { held: true, sapMessage: held.message });

  password = sys.sso ? null : await readPassword(sys);
  if (!password && !sys.sso && sys.passwordIn) throw fail("password_unreadable");

  // 3. A new tab, private from its first moment (no opener, no page the server saw), or the question's tab.
  let tabId = multiTab;
  if (tabId !== null) {
    if (otherLogons !== "keep") throw fail("multiple_logon", { tabId });
    privateTabs.add(tabId);
    await scheduleRecompute();
  } else if (newSession) {
    // A window of its own: sessions in tabs of one window take the front from each other, and Chrome slows the hidden ones.
    const win = await chrome.windows.create({ url: "about:blank", focused: true });
    tabId = win.tabs[0].id;
    privateTabs.add(tabId);
  } else {
    const tab = await chrome.tabs.create({ url: "about:blank", active: true });
    tabId = tab.id;
    privateTabs.add(tabId);
  }
  logonTabs.add(tabId);
  navErrors.delete(tabId);
  persistPrivate();
  // The copy that asked takes the tab first once it is shared: another copy's relay would otherwise take every new tab.
  if (conn) reserved.set(tabId, { conn, until: Infinity });
  // Chrome could not load the system's page: the tab only shows Chrome's error page, so the extension closes
  // the tab it opened (the side panel and the agent say why), and keeps one SAP showed a question in.
  let closeTab = false;
  const unreachable = (st) => {
    closeTab = tabId !== multiTab;
    return fail("unreachable", { host: hostOfUrl(sys.url), sapMessage: st.error || "", ...(closeTab ? {} : { tabId }) });
  };
  let ownAttach = false;
  try {
    await chrome.debugger.attach({ tabId }, "1.3");
    ownAttach = true;
    await chrome.debugger.sendCommand({ tabId }, "Page.enable").catch(() => {});
    // The user clicked Log on in the side panel, which keeps the window's focus: without this the logon
    // page never has focus (document.hasFocus() is false), and FOCUS refuses to type into it.
    await chrome.debugger.sendCommand({ tabId }, "Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => {});
    let state;
    if (multiTab !== null) state = { kind: "multi", host };
    else {
      // A service worker of the origin (one a shared page could have registered) never serves the logon page.
      await chrome.debugger.sendCommand({ tabId }, "Network.enable").catch(() => {});
      await chrome.debugger.sendCommand({ tabId }, "Network.setBypassServiceWorker", { bypass: true }).catch(() => {});
      // Not awaited: a host that never answers keeps Page.navigate open for as long as Chrome tries to connect.
      // An address Chrome cannot connect to (no such host, connection refused) answers with errorText at once.
      // A rejection only says the extension lost the tab (closed, debugger detached): the timeout handles it.
      chrome.debugger.sendCommand({ tabId }, "Page.navigate", { url: startUrl(sys) }).then(
        (r) => r && cannotConnect(r.errorText) && navErrors.set(tabId, { ...(navErrors.get(tabId) || { byRequest: new Map() }), failed: true, error: r.errorText }),
        () => {},
      );
      await sleep(300);
      state = await arrive(tabId, host, isApp);
    }
    if (state.kind === "unreachable") throw unreachable(state);
    if (state.kind === "timeout") throw fail("timeout", { tabId });
    if (state.kind === "sap_error") throw fail("sap_error", { tabId, sapMessage: state.message });
    if (state.kind === "identity_provider") {
      if (sys.sso || !password) return { ...base, state: "needs_user", reason: "identity_provider", tabId, message: agentText("identity_provider", sys, "", state) };
      throw fail("identity_provider", { tabId, host: state.host });
    }
    if (isApp(state)) return { ...base, state: sys.sso ? "sso" : newSession ? "logged_on" : "already", tabId };

    if (state.kind === "logon") {
      if (!password) {
        // No password saved, or single sign-on that still shows the logon page: the user types it in the tab.
        return { ...base, state: "needs_user", reason: sys.sso ? "sso_logon_page" : "no_password", tabId, message: "SAP shows its logon page and no password is saved: ask the user to log on in the tab that is now in front, then call sap_sessions." };
      }
      // SAP's own logon page, on the system's own host, fully loaded: nowhere else is anything typed.
      if (!state.loaded) state = await watch(tabId, 5000, (s) => (s.kind === "logon" && s.loaded && s.host === host ? s : null));
      if (state.kind !== "logon" || state.host !== host) throw fail("page_changed", { tabId, field: "logon form" });
      // Web GUI swaps its logon fields once its scripts run: let it settle.
      await sleep(800);
      // A system registered with https is never typed into over http (a downgrade on the way).
      const https = new URL(sys.url).protocol === "https:";
      if (sys.client && state.client) await typeInto(tabId, LOGON_SELECTORS.client, sys.client, host, https);
      if (sys.language) await evalIn(tabId, SET_LANGUAGE(sys.language)).catch(() => false);
      if (sys.user && !(await typeInto(tabId, LOGON_SELECTORS.user, sys.user, host, https))) throw fail("page_changed", { tabId, field: "user field" });
      if (!(await typeInto(tabId, LOGON_SELECTORS.password, password, host, https))) throw fail("page_changed", { tabId, field: "password field" });
      await evalIn(tabId, CLEAR_PASSWORDS_ON_LEAVE);
      const before = state.message || "";
      // Once, and only once: a refusal is reported, never tried again.
      if (!(await evalIn(tabId, SUBMIT))) await chrome.debugger.sendCommand({ tabId }, "Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
      // SAP answers with a new page, or with a new message on this one.
      state = await watch(tabId, LOGON_TIMEOUT_MS, (s) => {
        if (isApp(s) || s.kind === "multi" || s.kind === "password_change" || s.kind === "sap_error") return s;
        if (s.kind === "logon" && s.loaded && (!s.mark || (s.message && s.message !== before))) return s;
        if (s.host && s.host !== host && s.kind !== "loading") return { ...s, kind: "identity_provider" };
        return null;
      });
    }
    if (state.kind === "multi") {
      if (otherLogons !== "keep") throw fail("multiple_logon", { tabId });
      if (!(await evalIn(tabId, KEEP_OTHER_LOGONS))) throw fail("multiple_logon", { tabId });
      await sleep(1000);
      state = await watch(tabId, LOGON_TIMEOUT_MS, (s) => (isApp(s) || s.kind === "password_change" || s.kind === "sap_error" || (s.kind === "logon" && s.loaded) ? s : null));
    }
    if (state.kind === "unreachable") throw unreachable(state);
    if (state.kind === "sap_error") throw fail("sap_error", { tabId, sapMessage: state.message });
    if (state.kind === "password_change") throw fail("password_change", { tabId, sapMessage: state.message });
    if (state.kind === "identity_provider") throw fail("identity_provider", { tabId, host: state.host });
    if (state.kind === "logon") throw fail(refusalOf(state.message), { tabId, sapMessage: state.message || "" });
    if (isApp(state)) return { ...base, state: "logged_on", tabId };
    throw fail("timeout", { tabId });
  } finally {
    logonTabs.delete(tabId);
    navErrors.delete(tabId);
    // Before the tab is shared again: no password left in any field. A tab that still shows a password
    // field (SAP's logon page after a refusal, a new-password form, a sign-in page) is not shared at all:
    // the user may type there. It stays private until the field is gone.
    let keep = false;
    if (closeTab) {
      // It shows Chrome's error page: closed, with whatever it held, never shared.
      if (ownAttach) await chrome.debugger.detach({ tabId }).catch(() => {});
      await chrome.tabs.remove(tabId).catch(() => {});
    } else if (ownAttach) {
      await evalIn(tabId, CLEAR_PASSWORDS).catch(() => {});
      const st = await probe(tabId);
      keep = st.unreadable || PASSWORD_KINDS.includes(st.kind);
      if (!keep) await chrome.debugger.detach({ tabId }).catch(() => {});
    }
    if (keep) guardTab(tabId, { attachedOwn: true });
    else {
      privateTabs.delete(tabId);
      persistPrivate();
      invalidateTargets();
      await scheduleRecompute();
    }
  }
}

// After opening the system's address: SAP's logon page, a logged-on page, one of SAP's questions, or an
// identity provider (another host) that keeps its page up.
async function arrive(tabId, host, isApp) {
  let away = 0;
  return watch(tabId, LOGON_TIMEOUT_MS, (s) => {
    if (isApp(s)) return s;
    if (s.host === host && ["logon", "multi", "password_change", "sap_error"].includes(s.kind)) return s;
    if (s.host && s.host !== host && s.kind !== "loading") {
      // A sign-in form there, or the same page for a while: the provider waits for the user.
      away = away || Date.now();
      if (s.kind === "logon" || s.kind === "password_form" || Date.now() - away > IDP_WAIT_MS) return { ...s, kind: "identity_provider" };
    } else away = 0;
    return null;
  });
}

export async function focusTab(tabId) {
  const tab = await chrome.tabs.update(tabId, { active: true }).catch(() => null);
  if (tab && typeof tab.windowId === "number") await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
}
