// Pages with a password field: their tabs are held back from the server until the field is gone.

import { sleep } from "./util.js";
import { getSystems, kindOf } from "./systems.js";
import { getConfig } from "./config.js";
import { privateTabs, persistPrivate, invalidateTargets } from "./scope.js";
import { owners, reserved } from "./copies.js";
import { attached, detachTab } from "./attachment.js";
import { scheduleRecompute } from "./sharing.js";
import { probe, evalIn, CLEAR_PASSWORDS } from "./page.js";

// A tab that shows a password field (SAP's logon page, its new-password form, an identity provider's
// sign-in page) is never shared with the server: the user may type a password there, and a script the
// server ran in the page could read it. Such a tab is held back (private), watched with the extension's
// own debugger, and shared again once the field is gone. Held tabs survive a worker restart.
export const PASSWORD_KINDS = ["logon", "password_form", "password_change"];
export const guards = new Set();

// Is a registered system of kind "other" at this host?
async function otherSystemAt(host) {
  if (!host) return false;
  const hostOf = (u) => {
    try {
      return new URL(u).hostname;
    } catch {
      return null;
    }
  };
  return (await getSystems().catch(() => [])).some((x) => (x.kind || kindOf(x.url)) === "other" && hostOf(x.url) === host);
}

export async function guardTab(tabId, { attachedOwn = false, fresh = false } = {}) {
  if (guards.has(tabId)) return;
  guards.add(tabId);
  privateTabs.add(tabId);
  persistPrivate();
  // Detaches the server first (tabRemoved "logon"): the extension's own attachment follows.
  if (!attachedOwn) await scheduleRecompute();
  // Paused (Cancel on Chrome's debugging bar): the extension does not attach again until the user shares
  // again; the tab stays held back meanwhile.
  const paused = async () => (await getConfig()).paused;
  // A service worker of the origin never sees what the user sends from here: set on every new attachment.
  const bypass = async () => {
    await chrome.debugger.sendCommand({ tabId }, "Network.enable").catch(() => {});
    await chrome.debugger.sendCommand({ tabId }, "Network.setBypassServiceWorker", { bypass: true }).catch(() => {});
  };
  const attach = async () => {
    if (await chrome.debugger.attach({ tabId }, "1.3").then(() => true, () => false)) await bypass();
  };
  try {
    if (!attachedOwn) {
      if (attached.has(tabId)) await detachTab(tabId);
      if (!(await paused())) await attach();
    } else await bypass();
    if (fresh) {
      // The page was shared: a script the server left in it would outlive the detach. A fresh load has none.
      const url = await tabUrl(tabId, await chrome.tabs.get(tabId).catch(() => null));
      if (url) await chrome.debugger.sendCommand({ tabId }, "Page.navigate", { url }).catch(() => {});
    }
    // A page that shows neither the system nor a password field may still draw a form (SAP's UI5 logon):
    // held as long as a shared tab is watched after its load. Any page of an "other" system is that system
    // logged on (doLogonSteps' isApp): released at once.
    let plainSince = 0;
    for (;;) {
      await sleep(1500);
      if (!(await chrome.tabs.get(tabId).catch(() => null))) return; // closed
      if (logonTabs.has(tabId)) continue; // a logon runs in it
      // After a worker restart, or a detach. Paused: no new attachment, but a session the guard still holds
      // is probed and released (a tab it is not attached to probes as unreadable).
      if (!(await paused())) await attach();
      const st = await probe(tabId);
      if (st.unreadable || st.kind === "loading" || PASSWORD_KINDS.includes(st.kind)) {
        plainSince = 0;
        continue;
      }
      if (st.kind === "page" && !(await otherSystemAt(st.host)) && (plainSince ||= Date.now()) > Date.now() - PASSWORD_WATCH_MS) continue;
      break;
    }
    await evalIn(tabId, CLEAR_PASSWORDS).catch(() => {});
    await chrome.debugger.detach({ tabId }).catch(() => {});
  } finally {
    guards.delete(tabId);
    if (!logonTabs.has(tabId)) {
      privateTabs.delete(tabId);
      persistPrivate();
      invalidateTargets();
      await scheduleRecompute();
    }
  }
}

// After a shared tab loaded a page: does it show a password field? Then the user logs on elsewhere.
// Web GUI's logon page and SAP's UI5 logon draw their fields with scripts after the load event, later still
// in a busy or background tab: the tab is probed until it shows the system, a password field, or for 10 s.
// A newer load of the same tab takes over the watch.
const PASSWORD_WATCH_MS = 10000;
const passwordChecks = new Map();
export async function checkPasswordPage(tabId) {
  const token = {};
  passwordChecks.set(tabId, token);
  const end = Date.now() + PASSWORD_WATCH_MS;
  try {
    for (;;) {
      if (passwordChecks.get(tabId) !== token || !attached.has(tabId) || privateTabs.has(tabId)) return;
      const st = await probe(tabId);
      if (passwordChecks.get(tabId) !== token) return;
      if (PASSWORD_KINDS.includes(st.kind)) return await replaceForUser(tabId);
      if (st.kind === "app" || st.kind === "sap_error" || Date.now() > end) return;
      await sleep(500);
    }
  } finally {
    if (passwordChecks.get(tabId) === token) passwordChecks.delete(tabId);
  }
}

// A tab the server had (or could reach) that shows a password field: a script the server left in it, or
// a window of the same origin holding it, could read what the user types. So the user does not type there:
// the tab is emptied, and the same address opens in a new tab the server never had, held back until the
// user is through (guardTab).
export async function replaceForUser(tabId) {
  if (privateTabs.has(tabId)) return;
  // The copy that had the tab gets the new one first.
  const owner = owners.get(tabId);
  // Held back before anything is awaited: no command of the server's reaches the tab from here.
  privateTabs.add(tabId);
  persistPrivate();
  const t = await chrome.tabs.get(tabId).catch(() => null);
  const url = t ? await tabUrl(tabId, t) : null;
  await scheduleRecompute();
  if (attached.has(tabId)) await detachTab(tabId);
  await chrome.debugger.attach({ tabId }, "1.3").catch(() => {});
  await chrome.debugger.sendCommand({ tabId }, "Page.navigate", { url: "about:blank" }).catch(() => {});
  await chrome.debugger.detach({ tabId }).catch(() => {});
  if (t && !url) {
    // No address to open again: the emptied tab stays held back while it shows a password field.
    if (owner) reserved.set(tabId, { conn: owner, until: Infinity });
    guardTab(tabId);
    return;
  }
  privateTabs.delete(tabId);
  persistPrivate();
  if (!t) return; // closed
  const tab = await chrome.tabs.create({ url: "about:blank", active: true, windowId: t.windowId, index: t.index + 1 }).catch(() => null);
  if (!tab) return;
  privateTabs.add(tab.id);
  persistPrivate();
  if (owner) reserved.set(tab.id, { conn: owner, until: Infinity });
  let opened = false;
  try {
    await chrome.debugger.attach({ tabId: tab.id }, "1.3");
    await chrome.debugger.sendCommand({ tabId: tab.id }, "Network.enable").catch(() => {});
    await chrome.debugger.sendCommand({ tabId: tab.id }, "Network.setBypassServiceWorker", { bypass: true }).catch(() => {});
    await chrome.debugger.sendCommand({ tabId: tab.id }, "Page.navigate", { url });
    opened = true;
  } catch {}
  // The debugger could not open it: Chrome does, and the guard attaches as soon as it can. The user is
  // never left on an empty tab.
  if (!opened) await chrome.tabs.update(tab.id, { url }).catch(() => {});
  guardTab(tab.id, { attachedOwn: opened });
  await chrome.tabs.remove(tabId).catch(() => {});
}

// A tab's address. chrome.tabs leaves it out on a site Chrome did not grant (one IT's policy shares,
// allowedOrigins): the debugger's targets show it. null when neither does.
async function tabUrl(tabId, t) {
  if (t && t.url) return t.url;
  const targets = await chrome.debugger.getTargets().catch(() => []);
  const target = targets.find((x) => x.tabId === tabId && x.type === "page");
  return (target && target.url) || null;
}

// Tabs held back by an earlier worker: held again before anything is shared, watched again only once the
// earlier worker's attachments are released (released after, the guard's own session would go with them).
export async function restorePrivate(released) {
  const { privateTabs: stored = [] } = await chrome.storage.session.get("privateTabs");
  const ids = stored.filter((tabId) => Number.isInteger(tabId));
  for (const tabId of ids) privateTabs.add(tabId);
  await released;
  for (const tabId of ids) guardTab(tabId, { attachedOwn: false });
}

// Tabs a logon runs in right now (the guard leaves them to it).
export const logonTabs = new Set();
