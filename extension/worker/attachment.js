// The debugger on a tab: attached, let go of, and what is kept for each attached tab.

import { createNetworkLog } from "../policy.js";
import { isAllowedResourceUrl, privateTabs } from "./scope.js";
import { owners, reserved } from "./copies.js";

export const attached = new Set(); // tabIds this extension attached
export const attachedTargets = new Map(); // tabId -> CDP target id (= main frame id)
export const attaching = new Map(); // tabId -> pending attach promise

// Per attached tab:
export const children = new Map(); // tabId -> Map<childSessionId, {targetId, type, url, parent?, clientPage}>
export const rootClientPage = new Set(); // tabIds whose root session the client enabled Page on
// Network requests per tab, and the ExtraInfo events held until their request is known (policy.js).
export const network = createNetworkLog((u) => isAllowedResourceUrl(u));
export const requests = network.requests;
const pendingExtra = network.pendingExtra;
export const frameNav = new Map(); // tabId -> Map<frameId, url the frame last started navigating to or committed>

export function persistAttached() {
  chrome.storage.session.set({ attached: [...attached] }).catch(() => {});
}

export function forgetTabState(tabId) {
  children.delete(tabId);
  rootClientPage.delete(tabId);
  requests.delete(tabId);
  pendingExtra.delete(tabId);
  frameNav.delete(tabId);
}

export async function attachTab(tabId) {
  if (attached.has(tabId)) return;
  if (attaching.has(tabId)) return attaching.get(tabId);
  const p = chrome.debugger
    .attach({ tabId }, "1.3")
    .then(async () => {
      // Held back while this attach was on its way (a logon page, a logon): not the server's.
      if (privateTabs.has(tabId)) {
        await chrome.debugger.detach({ tabId }).catch(() => {});
        throw new Error("the tab is held back");
      }
      forgetTabState(tabId);
      attached.add(tabId);
      persistAttached();
      // Page events let the extension see every navigation start, whatever
      // the client enabled; the client gets them only after its own Page.enable.
      await chrome.debugger.sendCommand({ tabId }, "Page.enable").catch(() => {});
    })
    .finally(() => attaching.delete(tabId));
  attaching.set(tabId, p);
  return p;
}

// release: the copy that held the tab let go of it (or stopped). Otherwise (the tab left the shared sites, a
// logon page, sharing paused) the copy that held it takes it first when it is shared again.
export async function detachTab(tabId, release = false) {
  const had = attached.delete(tabId);
  const owner = owners.get(tabId);
  owners.delete(tabId);
  if (owner && !release) reserved.set(tabId, { conn: owner, until: Infinity });
  attachedTargets.delete(tabId);
  forgetTabState(tabId);
  if (had) persistAttached();
  try {
    await chrome.debugger.detach({ tabId });
  } catch {}
  return had;
}

// A new debugger session on a tab, for the copy that claimed it (owners stays as it is).
export async function resetSession(tabId) {
  attached.delete(tabId);
  attachedTargets.delete(tabId);
  forgetTabState(tabId);
  persistAttached();
  await chrome.debugger.detach({ tabId }).catch(() => {});
}

// Runs f with the extension's debugger on the tab: the server's attachment when the tab is shared, else a short one of its own.
export async function withOwnDebugger(tabId, f) {
  // The relay's attach still under way: its session, once there, is the one to use (a second attach fails).
  if (attaching.has(tabId)) await attaching.get(tabId).catch(() => {});
  if (attached.has(tabId)) return f();
  await chrome.debugger.attach({ tabId }, "1.3");
  try {
    return await f();
  } finally {
    await chrome.debugger.detach({ tabId }).catch(() => {});
  }
}
