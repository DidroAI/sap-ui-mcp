// The shared tabs: which they are now, and what the copies of the server hear when that changes.

import { originOf } from "./systems.js";
import { privateTabs, scope, isAllowedUrl, readScope, noteTargets } from "./scope.js";
import { owners, reserved, holderOf, conns, sendTo } from "./copies.js";
import { attached, detachTab } from "./attachment.js";

// A tab a copy logged on in is that copy's to take first, for this long after it is shared.
const RESERVE_MS = 60000;
export let known = new Map(); // tabId -> Tab: allowed tabs the relay has been told about
export let allowedCache = new Map(); // tabId -> Tab, refreshed by computeAllowed()
export const recentlyClosed = new Set();

// A new tab opened from a tab a copy holds (an /o session, a window the page opened) is that copy's to take first:
// reserved before any copy hears of it.
function reserveForOpeners(allowed) {
  for (const [tabId, tab] of allowed) {
    if (known.has(tabId) || owners.has(tabId) || reserved.has(tabId) || !Number.isInteger(tab.openerTabId)) continue;
    const opener = holderOf(tab.openerTabId);
    if (opener) reserved.set(tabId, { conn: opener, until: Infinity });
  }
}

// A reservation whose wait is over: the tab goes to the first copy that asks, and every copy hears of it again.
function endReservation(tabId, r) {
  if (reserved.get(tabId) !== r) return;
  reserved.delete(tabId);
  if (!holderOf(tabId)) reoffer(tabId, null);
}

// A tab a copy let go of: the other copies that know it hear of it again (tabAdded), so one of them may take it.
export function reoffer(tabId, from) {
  const tab = allowedCache.get(tabId);
  if (!tab || privateTabs.has(tabId) || scope.paused) return;
  for (const c of conns.values()) if (c !== from && c.told.has(tabId)) sendTo(c, { type: "tabAdded", tab });
}

// Between two documents Chromium reports a tab's URL as "" for a moment. An attached shared tab stays shared
// meanwhile, as it was (its navigation's destination was checked when it started: leaves()), so the server's
// session is not torn down and set up again; its commands wait for the URL (cdp). A URL still blank after
// BLANK_HOLD_MS, or one that commits off the shared sites, ends the sharing as before.
export const BLANK_HOLD_MS = 1500;
const blankSince = new Map(); // tabId -> when its URL went blank
function holdBlank(tabId, s, now) {
  const old = known.get(tabId);
  if (!old || !attached.has(tabId) || privateTabs.has(tabId) || !isAllowedUrl(old.url, s)) return false;
  if (!blankSince.has(tabId)) {
    blankSince.set(tabId, now);
    setTimeout(scheduleRecompute, BLANK_HOLD_MS + 50);
  }
  return now - blankSince.get(tabId) < BLANK_HOLD_MS;
}

// All page targets with a tab, plus the allowed subset as Tab objects.
// chrome.debugger.getTargets() shows url and title of every tab without the
// "tabs" permission (tab.url from chrome.tabs is hidden for non-granted sites).
export async function computeAllowed() {
  const s = await readScope();
  const targets = await chrome.debugger.getTargets();
  noteTargets(targets);
  const all = new Map();
  const allowed = new Map();
  const now = Date.now();
  for (const t of targets) {
    if (t.type !== "page" || typeof t.tabId !== "number" || all.has(t.tabId)) continue;
    all.set(t.tabId, t);
    if (isAllowedUrl(t.url, s) && !privateTabs.has(t.tabId)) allowed.set(t.tabId, { tabId: t.tabId, targetId: t.id, url: t.url, title: t.title });
    else if (t.url === "" && holdBlank(t.tabId, s, now)) allowed.set(t.tabId, known.get(t.tabId));
  }
  for (const tabId of [...blankSince.keys()]) if (all.get(tabId)?.url !== "") blankSince.delete(tabId);
  await Promise.all(
    [...allowed.values()].map(async (tab) => {
      try {
        const ct = await chrome.tabs.get(tab.tabId);
        if (typeof ct.openerTabId === "number") tab.openerTabId = ct.openerTabId;
      } catch {}
    }),
  );
  allowedCache = allowed;
  return { allowed, all };
}

// Recompute the allowed set, detach what left it, tell the relay the diff.
// Serialized; bursts of tab events are coalesced.
let recomputeChain = Promise.resolve();
let recomputeQueued = false;
let blankUrlRetries = 0;
let blankUrlTimer = null;
export function scheduleRecompute() {
  if (recomputeQueued) return recomputeChain;
  recomputeQueued = true;
  recomputeChain = recomputeChain
    .then(() => {
      recomputeQueued = false;
      return recompute();
    })
    .catch((e) => console.warn("recompute", e));
  return recomputeChain;
}

async function recompute() {
  const { allowed, all } = await computeAllowed();
  const reasons = new Map();
  const reasonFor = (tabId, old) => {
    if (scope.paused) return "paused";
    if (privateTabs.has(tabId)) return "logon";
    if (recentlyClosed.has(tabId) || !all.has(tabId)) return "closed";
    const t = all.get(tabId);
    if (old && originOf(old.url) !== originOf(t.url)) return "left_origin";
    if (old && !isAllowedUrl(old.url)) return "origin_revoked";
    return "left_origin";
  };
  for (const tabId of [...attached]) {
    if (!allowed.has(tabId)) {
      reasons.set(tabId, reasonFor(tabId, known.get(tabId)));
      await detachTab(tabId);
    }
  }
  reserveForOpeners(allowed);
  // Every copy hears what changed since it was last told.
  for (const c of conns.values()) {
    for (const [tabId, old] of c.told) {
      if (!allowed.has(tabId)) sendTo(c, { type: "tabRemoved", tabId, reason: reasons.get(tabId) || reasonFor(tabId, old) });
    }
    for (const [tabId, tab] of allowed) if (!c.told.has(tabId)) sendTo(c, { type: "tabAdded", tab });
    c.told = new Map(allowed);
  }
  known = new Map(allowed);
  recentlyClosed.clear();
  // A reserved tab's wait starts once it is shared; a tab that closed, or a copy that left, holds nothing.
  for (const [tabId, r] of reserved) {
    if (!all.has(tabId) || conns.get(r.conn.port) !== r.conn) reserved.delete(tabId);
    else if (r.until === Infinity && allowed.has(tabId)) {
      r.until = Date.now() + RESERVE_MS;
      setTimeout(() => endReservation(tabId, r), RESERVE_MS + 100);
    }
  }
  // During a cross-process navigation Chromium can transiently report url: "" on a page target;
  // fail closed now, then re-check briefly so the tab is shared once the URL commits.
  const hasBlankUrl = [...all.values()].some((t) => t.url === "" && !privateTabs.has(t.tabId));
  if (hasBlankUrl && conns.size && blankUrlRetries < 8) {
    blankUrlRetries++;
    if (!blankUrlTimer) {
      blankUrlTimer = setTimeout(() => {
        blankUrlTimer = null;
        scheduleRecompute();
      }, 100);
    }
  } else if (!hasBlankUrl) {
    blankUrlRetries = 0;
  }
}

// Detach now (events stop at once: `attached` is updated synchronously), tell
// the relay in order with the other tab messages, then recompute: if the
// navigation did not happen after all (a download, a 204), the tab comes back
// with tabAdded.
export function leaveOrigin(tabId) {
  detachTab(tabId);
  recomputeChain = recomputeChain
    .then(() => {
      known.delete(tabId);
      for (const c of conns.values()) if (c.told.delete(tabId)) sendTo(c, { type: "tabRemoved", tabId, reason: "left_origin" });
    })
    .catch(() => {});
  scheduleRecompute();
}
