// Child sessions of an attached tab (frames of another site, workers): only those of shared sites are kept.

import { isAllowedChildUrl } from "./scope.js";
import { sendTo, owners } from "./copies.js";
import { children, requests, frameNav } from "./attachment.js";

const MAX_FRAMES_PER_TAB = 1000;

export function kidsOf(tabId) {
  let k = children.get(tabId);
  if (!k) children.set(tabId, (k = new Map()));
  return k;
}

export function sessionTarget(tabId, sessionId) {
  return sessionId ? { tabId, sessionId } : { tabId };
}

// Detach a child the client must not use. A child paused by
// waitForDebuggerOnStart is resumed first (Chrome keeps it paused when the
// session that paused it just detaches); if the detach fails, resume, retry.
async function releaseChild(tabId, parentSessionId, childSessionId, waiting) {
  const parent = sessionTarget(tabId, parentSessionId);
  if (waiting) await chrome.debugger.sendCommand({ tabId, sessionId: childSessionId }, "Runtime.runIfWaitingForDebugger").catch(() => {});
  try {
    await chrome.debugger.sendCommand(parent, "Target.detachFromTarget", { sessionId: childSessionId });
  } catch {
    try {
      await chrome.debugger.sendCommand({ tabId, sessionId: childSessionId }, "Runtime.runIfWaitingForDebugger");
    } catch {}
    try {
      await chrome.debugger.sendCommand(parent, "Target.detachFromTarget", { sessionId: childSessionId });
    } catch {}
  }
}

// Untrack a child and its descendants. synthetic: tell the relay they are
// gone (Chrome's own detachedFromTarget events for them are dropped, since
// they are no longer tracked).
export function dropChild(tabId, sessionId, synthetic) {
  const kids = children.get(tabId);
  if (!kids || !kids.has(sessionId)) return;
  for (const [sid, c] of [...kids]) if (c.parent === sessionId) dropChild(tabId, sid, true);
  const c = kids.get(sessionId);
  kids.delete(sessionId);
  const reqs = requests.get(tabId);
  if (reqs) for (const k of [...reqs.keys()]) if (k.startsWith(sessionId + "|")) reqs.delete(k);
  if (synthetic) {
    const msg = { type: "event", tabId, method: "Target.detachedFromTarget", params: { sessionId, targetId: c.targetId } };
    if (c.parent) msg.sessionId = c.parent;
    sendTo(owners.get(tabId), msg);
  }
}

// A tracked child moved to a site that is not shared.
export function kickChild(tabId, sessionId) {
  const c = children.get(tabId)?.get(sessionId);
  if (!c) return;
  dropChild(tabId, sessionId, true);
  releaseChild(tabId, c.parent, sessionId);
}

export function noteFrameNav(tabId, method, p) {
  let frameId;
  let url;
  if (method === "Page.frameStartedNavigating" || method === "Page.frameRequestedNavigation") {
    frameId = p.frameId;
    url = p.url;
  } else if (method === "Page.frameNavigated" && p.frame) {
    frameId = p.frame.id;
    url = p.frame.url;
  } else return;
  if (typeof frameId !== "string" || typeof url !== "string") return;
  let m = frameNav.get(tabId);
  if (!m) frameNav.set(tabId, (m = new Map()));
  m.delete(frameId);
  m.set(frameId, url);
  while (m.size > MAX_FRAMES_PER_TAB) m.delete(m.keys().next().value);
}

export function onChildAttached(tabId, parentSessionId, params) {
  const sid = params.sessionId;
  const info = params.targetInfo || {};
  if (typeof sid !== "string") return false;
  let url = info.url;
  if (info.type === "iframe" && (!url || url === "about:blank")) {
    // An OOPIF exists because of a cross-site navigation. Attached while
    // waiting for the debugger, it has no URL yet: judge it by the navigation
    // its frame started (seen in the parent's Page events), refuse if unknown.
    url = frameNav.get(tabId)?.get(info.targetId);
    if (!url) {
      releaseChild(tabId, parentSessionId, sid, params.waitingForDebugger);
      return false;
    }
  }
  if (!isAllowedChildUrl(url)) {
    releaseChild(tabId, parentSessionId, sid, params.waitingForDebugger);
    return false;
  }
  kidsOf(tabId).set(sid, { targetId: info.targetId, type: info.type, url, parent: parentSessionId, clientPage: false });
  if (info.type === "iframe" || info.type === "page") {
    // As for the tab itself: see the child's navigations whatever the client enables.
    chrome.debugger.sendCommand({ tabId, sessionId: sid }, "Page.enable").catch(() => {});
  }
  return true;
}
