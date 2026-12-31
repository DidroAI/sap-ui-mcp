// The side panel's view of the agent: who it is, what it may do, its last steps, the tab it works in.

import { str } from "./util.js";
import { conns, owners } from "./copies.js";

// The shared tab the server sent its last command to, for the side panel.
export let agentTab = null; // { tabId, at }

// Who the agent is and what it may do (the server's "panel" note), and its last steps ("activity").
// Kept in session storage: the worker may restart, Chrome's restart forgets them.
const ACTIVITY_MAX = 80;
let panelInfo = null;
export let activity = [];
export const panelRestored = chrome.storage.session
  .get(["panelInfo", "activity"])
  .then((r) => {
    panelInfo = r.panelInfo || null;
    activity = Array.isArray(r.activity) ? r.activity : [];
  })
  .catch(() => {});

// With several copies, the panel shows the last one that said who it is; each copy's name is in its row.
export function onServerNote(m, conn) {
  if (m.type === "panel") {
    const p = m.policy && typeof m.policy === "object" ? m.policy : {};
    const list = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === "string").slice(0, 50).map((x) => x.slice(0, 40)) : []);
    panelInfo = {
      agent: str(m.agent, 40),
      // "listed": writes on only on the systems of SAP_WRITE_SYSTEMS (writeSystems).
      policy: { write: ["off", "on", "listed"].includes(p.write) ? p.write : "", writeSystems: Array.isArray(p.writeSystems) ? p.writeSystems.filter((x) => typeof x === "string").slice(0, 50).map((x) => x.slice(0, 100)) : [], systems: list(p.systems), transactions: list(p.transactions), blocked: list(p.blocked), logoff: !!p.logoff },
      at: Date.now(),
    };
    if (conn) {
      conn.agent = panelInfo.agent;
      conn.panel = panelInfo;
    }
    chrome.storage.session.set({ panelInfo }).catch(() => {});
    return;
  }
  // Only what ran or was refused; a step in any other state (an older server's) is not shown as done.
  if (m.type === "activity" && ["ran", "refused"].includes(m.state)) {
    const e = {
      state: m.state,
      do: str(m.do, 20),
      label: str(m.label, 80),
      value: str(m.value, 80),
      transaction: str(m.transaction, 40),
      title: str(m.title, 120),
      system: str(m.system, 20),
      client: str(m.client, 3),
      agent: str(m.agent, 40),
      at: Date.now(),
    };
    activity.push(e);
    if (activity.length > ACTIVITY_MAX) activity = activity.slice(-ACTIVITY_MAX);
    // The name of the copy that took the step (its panel note may be the one shown).
    if (e.agent && conn) {
      conn.agent = e.agent;
      if (conn.panel) conn.panel.agent = e.agent;
    } else if (e.agent && panelInfo) panelInfo.agent = e.agent;
    chrome.storage.session.set({ activity }).catch(() => {});
  }
}

// The side panel's Clear: only this file may set `activity` (an import cannot be assigned).
export async function clearActivity() {
  activity = [];
  await chrome.storage.session.set({ activity }).catch(() => {});
}

// What the side panel says the agent may do, with several copies: the copy that works in the tab the agent
// used last; else the copy that may save the most (saves on, then on listed systems: the panel never says saves
// are off while one copy may save); else the copy that spoke last. With no copy connected, what the last one said.
const SAVES_RANK = { on: 2, listed: 1 };
export function shownInfo() {
  const told = [...conns.values()].filter((c) => c.panel);
  if (!told.length) return panelInfo;
  const working = agentTab ? owners.get(agentTab.tabId) : null;
  if (working && working.panel) return working.panel;
  const rank = (c) => SAVES_RANK[c.panel.policy.write] || 0;
  return told.sort((a, b) => rank(b) - rank(a) || b.panel.at - a.panel.at)[0].panel;
}

export function noteAgentTab(tabId) {
  agentTab = { tabId, at: Date.now() };
}
