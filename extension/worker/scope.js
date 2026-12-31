// Which sites are shared, which tabs are held back, and the tabs' addresses as Chrome has them now.

import {
  isAllowedUrl as urlAllowed,
  isAllowedResourceUrl as resourceAllowed,
  isAllowedChildUrl as childAllowed,
  webPattern,
  isBareWildcard,
} from "../policy.js";
import { systemPattern } from "./systems.js";
import { getConfig } from "./config.js";

const TARGETS_CACHE_MS = 150; // how stale the tab URL checked before each cdp command may be
export let scope = { patterns: [], granted: [], managed: [], wildcard: false, paused: false }; // last scope read
// Tabs the extension is logging on in: never shared until the logon page is gone.
export const privateTabs = new Set();

// The checks of policy.js, against the scope last read.
export function isAllowedUrl(urlString, s = scope) {
  return urlAllowed(urlString, s);
}
export function isAllowedResourceUrl(u) {
  return resourceAllowed(u, scope);
}
export function isAllowedChildUrl(u) {
  return childAllowed(u, scope);
}

export async function readScope() {
  const [perms, cfg] = await Promise.all([chrome.permissions.getAll(), getConfig()]);
  const grantedAll = (perms.origins || []).filter(webPattern);
  const managedAll = cfg.managedOrigins.filter(webPattern);
  const specific = grantedAll.filter((p) => !isBareWildcard(p));
  // Sites added with "Allow this site" while Chrome already allows every
  // site (the permission request then adds no pattern of its own); they
  // still need Chrome's grant, so removing site access in Chrome revokes them.
  const added = [];
  for (const p of cfg.sites) {
    if (!webPattern(p) || isBareWildcard(p) || specific.includes(p)) continue;
    try {
      if (await chrome.permissions.contains({ origins: [p] })) added.push(p);
    } catch {}
  }
  const granted = [...new Set([...specific, ...added])];
  const managed = managedAll.filter((p) => !isBareWildcard(p));
  const wildcard = grantedAll.some(isBareWildcard) || managedAll.some(isBareWildcard);
  scope = { patterns: [...new Set([...granted, ...managed])], granted, managed, wildcard, paused: cfg.paused };
  return scope;
}

// chrome.debugger.getTargets(), cached briefly: checked before every cdp command.
let targetsCache = null;
let targetsAt = 0;
let targetsInFlight = null;
export function noteTargets(t) {
  targetsCache = t;
  targetsAt = Date.now();
}
export function invalidateTargets() {
  targetsCache = null;
}
export async function currentTargets() {
  if (targetsCache && Date.now() - targetsAt <= TARGETS_CACHE_MS) return targetsCache;
  if (!targetsInFlight) {
    targetsInFlight = chrome.debugger
      .getTargets()
      .then((t) => (noteTargets(t), t))
      .finally(() => (targetsInFlight = null));
  }
  return targetsInFlight;
}

// Gives Chrome's grant of a system's site back, unless another system is on it or the organization allows it.
export async function releaseSite(pattern, systems) {
  if (!pattern || systems.some((x) => systemPattern(x.url) === pattern) || scope.managed.includes(pattern)) return;
  await chrome.permissions.remove({ origins: [pattern] }).catch(() => {});
}

export function persistPrivate() {
  chrome.storage.session.set({ privateTabs: [...privateTabs] }).catch(() => {});
}
