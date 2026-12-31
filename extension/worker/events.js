// The debugger's events: a tab that leaves the shared sites is let go, the rest goes to the copy that holds the tab.

import { privateTabs, isAllowedUrl, isAllowedChildUrl } from "./scope.js";
import { sendTo, owners, reserved } from "./copies.js";
import { attached, attachedTargets, rootClientPage, network, forgetTabState, persistAttached } from "./attachment.js";
import { kidsOf, noteFrameNav, kickChild, onChildAttached, dropChild } from "./children.js";
import { leaveOrigin, recentlyClosed, scheduleRecompute } from "./sharing.js";
import { noteNavError } from "./page.js";
import { logonTabs, checkPasswordPage, guards } from "./password-pages.js";

// The URL a main-frame event says the frame is going to, or null. The main
// frame's id is the target id (the tab's, or the child's for an OOPIF).
// Caught at the start of the navigation (before the request goes out) so
// nothing of a non-allowed page reaches the relay: not its URL, request
// headers or cookies, nor its content.
function mainFrameDestination(main, method, params, isChild) {
  if (!params) return null;
  switch (method) {
    case "Page.frameStartedNavigating":
    case "Page.frameRequestedNavigation":
      return params.frameId === main && (method !== "Page.frameRequestedNavigation" || params.disposition === "currentTab") ? params.url : null;
    case "Page.frameNavigated":
      // An OOPIF's root frame keeps its parentId in the child session: match it by id.
      if (!params.frame) return null;
      return (isChild ? params.frame.id === main : !params.frame.parentId) ? params.frame.url : null;
    case "Network.requestWillBeSent":
      return params.type === "Document" && params.frameId === main && params.request ? params.request.url : null;
    default:
      return null;
  }
}

function leaves(dest, method, allowedFn) {
  // At the start of a navigation only http(s) destinations count (a
  // javascript: URL is not a navigation); once committed, anything that is
  // not allowed (about:blank, chrome-error://) is outside the scope.
  return dest !== null && dest !== undefined && !allowedFn(dest) && (method === "Page.frameNavigated" || /^https?:/i.test(dest));
}

// A tab's events go to the copy that holds it, and to no other.
function forward(tabId, sid, method, params) {
  const msg = { type: "event", tabId, method, params };
  if (sid) msg.sessionId = sid;
  sendTo(owners.get(tabId), msg);
}

chrome.debugger.onEvent.addListener((source, method, params) => {
  const tabId = source.tabId;
  if (logonTabs.has(tabId) && !source.sessionId) noteNavError(tabId, method, params || {});
  if (!attached.has(tabId) || privateTabs.has(tabId)) return;
  params = params || {};
  const sid = source.sessionId;
  const kids = kidsOf(tabId);
  const child = sid ? kids.get(sid) : null;
  if (sid && !child) return; // a child the client may not use, or already gone
  if (method.startsWith("Fetch.") || method === "Target.receivedMessageFromTarget") return;
  if (method.startsWith("Page.frame")) noteFrameNav(tabId, method, params);

  if (!sid) {
    const dest = mainFrameDestination(attachedTargets.get(tabId), method, params, false);
    if (leaves(dest, method, isAllowedUrl)) {
      leaveOrigin(tabId);
      return;
    }
  } else if (child.type === "iframe" || child.type === "page") {
    const dest = mainFrameDestination(child.targetId, method, params, true);
    if (leaves(dest, method, isAllowedChildUrl)) {
      kickChild(tabId, sid);
      return;
    }
    if (method === "Page.frameNavigated" && dest) child.url = dest;
  }

  // A shared tab that loads a page with a password field (SAP's logon page after a timeout, a sign-in
  // page): held back before the user can type there.
  if (!sid && method === "Page.loadEventFired") setTimeout(() => checkPasswordPage(tabId), 800);
  else if (!sid && method === "Page.frameNavigated" && params.frame && !params.frame.parentId) checkPasswordPage(tabId);

  switch (method) {
    case "Target.attachedToTarget":
      if (onChildAttached(tabId, sid, params)) forward(tabId, sid, method, params);
      return;
    case "Target.detachedFromTarget":
      if (!kids.has(params.sessionId)) return;
      dropChild(tabId, params.sessionId, false);
      forward(tabId, sid, method, params);
      return;
    case "Target.targetInfoChanged": {
      const info = params.targetInfo || {};
      const own = info.targetId === attachedTargets.get(tabId);
      const entry = [...kids].find(([, c]) => c.targetId === info.targetId);
      if (entry) {
        if (!isAllowedChildUrl(info.url)) {
          kickChild(tabId, entry[0]);
          return;
        }
        entry[1].url = info.url;
      } else if (!own) return;
      else if (info.url === "") return; // between two documents: see holdBlank
      else if (!isAllowedUrl(info.url)) {
        leaveOrigin(tabId);
        return;
      }
      forward(tabId, sid, method, params);
      return;
    }
  }

  // Page events the extension enabled for itself reach the client only after its own Page.enable.
  if (method.startsWith("Page.") && !(sid ? child.clientPage : rootClientPage.has(tabId))) return;

  if (method.startsWith("Network.")) {
    for (const [mth, p] of network.filterNetworkEvent(tabId, sid, method, params)) forward(tabId, sid, mth, p);
    return;
  }
  forward(tabId, sid, method, params);
});

chrome.debugger.onDetach.addListener(async (source, reason) => {
  const tabId = source.tabId;
  const owner = owners.get(tabId);
  if (!attached.delete(tabId)) {
    // Cancel on the bar while the extension only watches a held tab (guardTab): sharing pauses all the same.
    if (reason === "canceled_by_user" && guards.has(tabId)) await chrome.storage.local.set({ paused: true });
    return;
  }
  owners.delete(tabId);
  if (owner) reserved.set(tabId, { conn: owner, until: Infinity });
  forgetTabState(tabId);
  persistAttached();
  sendTo(owner, { type: "detached", tabId, reason });
  if (reason === "canceled_by_user") {
    // Cancel on Chrome's "started debugging this browser" bar: stop sharing
    // everywhere until the user clicks Share again in the side panel.
    await chrome.storage.local.set({ paused: true });
  }
  if (reason === "target_closed") recentlyClosed.add(tabId);
  scheduleRecompute();
});
