// What the side panel (panel.js) asks: its state, and each of its buttons.

import { normalizeCode, CODE_LENGTH } from "../code.js";
import { RECORDING_OFF, proposedOf } from "../record.js";
import { str } from "./util.js";
import { tabOfSystem, kindOf, suggestionFor, systemPattern, getSystems, newId, putSystems } from "./systems.js";
import { getConfig } from "./config.js";
import { scope, privateTabs, releaseSite } from "./scope.js";
import { conns, owners } from "./copies.js";
import { attached } from "./attachment.js";
import { computeAllowed, scheduleRecompute } from "./sharing.js";
import { helperInfo, pairWithHelper } from "./helper.js";
import { forgetPassword, savePassword } from "./passwords.js";
import { logons, logonSystem, focusTab } from "./logon.js";
import { clearActivity, agentTab, panelRestored, shownInfo, activity } from "./agent-view.js";
import { recordingRestored, recording, serverRequest, libraryUrl } from "./recording.js";
import { status, EXT_VERSION, ensureConnected, reconnect } from "./connection.js";

const AGENT_TAB_FRESH_MS = 10 * 60 * 1000;

async function panelState(tabId) {
  const cfg = await getConfig();
  const { allowed, all } = await computeAllowed();
  const h = await helperInfo();
  let currentTab = null;
  if (Number.isInteger(tabId) && all.has(tabId)) {
    const t = all.get(tabId);
    const system = cfg.systems.find((x) => tabOfSystem(x, t.url)) || null;
    currentTab = { tabId, title: t.title, shared: allowed.has(tabId), system: system ? system.id : null, kind: system ? system.kind || kindOf(system.url) : null, suggestion: system ? null : suggestionFor(t) };
  }
  const shared = [...attached].map((id) => allowed.get(id)).filter(Boolean);
  let agent = null;
  if (conns.size && agentTab && Date.now() - agentTab.at < AGENT_TAB_FRESH_MS && allowed.has(agentTab.tabId)) {
    const t = allowed.get(agentTab.tabId);
    const system = cfg.systems.find((x) => tabOfSystem(x, t.url));
    agent = { tabId: agentTab.tabId, title: t.title, system: system ? system.name : null };
  }
  const targets = [...all.values()];
  await panelRestored;
  await recordingRestored;
  return {
    status: status.state,
    port: status.port,
    // Each copy of the server that is connected, with the tabs it holds.
    copies: [...conns.values()].map((c) => ({ port: c.port, agent: c.agent, version: c.version, tabs: [...owners.values()].filter((o) => o === c).length })),
    code: { set: !!cfg.code, managed: cfg.codeManaged, managedInvalid: cfg.codeManagedInvalid },
    helper: h,
    portSetting: { value: cfg.port, managed: cfg.portManaged },
    paused: cfg.paused,
    managedOrigins: scope.managed,
    // Open: a tab the user can switch to; a tab held back at a logon page counts as not open.
    systems: cfg.systems.map((x) => ({ ...x, kind: x.kind || kindOf(x.url), open: targets.some((t) => tabOfSystem(x, t.url) && !privateTabs.has(t.tabId)), loggingOn: logons.has(x.id) })),
    shared,
    agent,
    agentInfo: shownInfo(),
    activity,
    currentTab,
    recording,
    recordingDisabled: cfg.recordingDisabled,
    // The server can start and stop a recording from the panel (an older one cannot), in a Fiori tab too.
    serverRecords: [...conns.values()].some((c) => c.requests.includes("record")),
    serverRecordsFiori: [...conns.values()].some((c) => c.requests.includes("record-fiori")),
    version: EXT_VERSION,
  };
}

function cleanSystemInput(input) {
  const name = String(input.name || "").trim().slice(0, 60);
  if (!name) throw new Error("Give the system a name.");
  let url;
  try {
    url = new URL(String(input.url || "").trim());
  } catch {
    throw new Error("The address must be a full URL, such as https://sap.example.com/sap/bc/ui2/flp.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("The address must start with https:// or http://.");
  const client = String(input.client || "").trim();
  if (client && !/^\d{3}$/.test(client)) throw new Error("The client has three digits, such as 100.");
  const language = String(input.language || "").trim().toUpperCase();
  if (language && !/^[A-Z0-9]{1,2}$/.test(language)) throw new Error("The language is SAP's one- or two-letter key, such as EN or DE.");
  const user = String(input.user || "").trim().toUpperCase().slice(0, 40);
  return { name, url: url.toString(), kind: kindOf(url.toString()), client, language, user, sso: !!input.sso };
}

export async function handlePanel(msg) {
  switch (msg && msg.cmd) {
    case "wake":
      ensureConnected({ force: true }); // the side panel opened: look for a server now, not at the next retry
      return { ok: true };
    case "state":
      return panelState(msg.tabId);
    case "pair": {
      const r = await pairWithHelper();
      if (r.ok) reconnect();
      return r;
    }
    case "setCode": {
      const code = normalizeCode(msg.code);
      if (!code) {
        await chrome.storage.local.remove("pairingCode");
        return { ok: true, code };
      }
      if (code.length !== CODE_LENGTH) throw new Error(`A pairing code has ${CODE_LENGTH} letters and digits; this one has ${code.length}.`);
      await chrome.storage.local.set({ pairingCode: code });
      return { ok: true, code };
    }
    case "saveSystem": {
      // The side panel asked Chrome for the site (chrome.permissions.request) in the click itself.
      const fields = cleanSystemInput(msg.system || {});
      const pattern = systemPattern(fields.url);
      if (!(await chrome.permissions.contains({ origins: [pattern] }))) throw new Error("Chrome did not allow the extension on this site.");
      const list = await getSystems();
      const old = msg.system.id ? list.find((x) => x.id === msg.system.id) : null;
      if (list.some((x) => x !== old && x.name.toLowerCase() === fields.name.toLowerCase())) throw new Error(`There is a system named ${fields.name} already.`);
      const sys = { ...(old || { id: newId(), passwordIn: null }), ...fields };
      // A password never follows a system to another address (host, scheme or port): it was saved for the old one.
      const moved = old && old.passwordIn && new URL(old.url).origin !== new URL(fields.url).origin;
      if (moved && !(typeof msg.password === "string" && msg.password !== "")) {
        await forgetPassword(old);
        sys.passwordIn = null;
      }
      // The user acted on what SAP said last (a new password, another user or client): the next logon may try.
      delete sys.logonIssue;
      if (fields.sso) {
        if (old && old.passwordIn) await forgetPassword(old);
        sys.passwordIn = null;
      } else if (typeof msg.password === "string" && msg.password !== "") {
        sys.passwordIn = await savePassword(sys, msg.password);
      } else if (msg.clearPassword && old && old.passwordIn) {
        await forgetPassword(old);
        sys.passwordIn = null;
      }
      const saved = old ? list.map((x) => (x.id === old.id ? sys : x)) : [...list, sys];
      await putSystems(saved);
      // Moved to another host: the old one is no longer shared.
      if (old) await releaseSite(systemPattern(old.url), saved);
      scheduleRecompute();
      return { ok: true, id: sys.id, passwordIn: sys.passwordIn };
    }
    case "deleteSystem": {
      const list = await getSystems();
      const sys = list.find((x) => x.id === msg.id);
      if (!sys) return { ok: true };
      await forgetPassword(sys);
      const rest = list.filter((x) => x.id !== sys.id);
      await putSystems(rest);
      await releaseSite(systemPattern(sys.url), rest);
      scheduleRecompute();
      return { ok: true };
    }
    case "openSystem": {
      try {
        const r = await logonSystem(msg.id, { by: "user" });
        if (r.tabId) await focusTab(r.tabId);
        return { ok: true, state: r.state, message: r.message || "" };
      } catch (e) {
        return { ok: false, error: e.message || String(e), reason: e.reason || "", message: e.sapMessage || "" };
      }
    }
    case "setPort": {
      const p = msg.port === null || msg.port === "" ? null : Number(msg.port);
      if (p === null) await chrome.storage.local.remove("port");
      else if (Number.isInteger(p) && p > 0 && p < 65536) await chrome.storage.local.set({ port: p });
      else throw new Error("invalid port");
      return { ok: true };
    }
    // Sharing stops only from Chrome's own bar (Cancel on "started debugging this browser"); the panel shares again.
    case "resume":
      await chrome.storage.local.set({ paused: false });
      return { ok: true };
    // Start or Stop recording what the user does in the tab in front; the server holds the recording.
    case "record": {
      const action = msg.action === "stop" || msg.action === "accept" ? msg.action : "start";
      // The policy refuses Start only: a recording still on can always be stopped, and its checks added.
      if (action === "start" && (await getConfig()).recordingDisabled) throw new Error(RECORDING_OFF);
      if (action === "start" && !(Number.isInteger(msg.tabId) && (await computeAllowed()).allowed.has(msg.tabId))) throw new Error("This tab is not shared with the agent. Add its SAP system first.");
      // Add checks: the recording's name as the server gave it, and the checks the user ticked (PROTOCOL.md, "Recording").
      if (action === "accept") {
        const accept = Array.isArray(msg.accept) ? msg.accept.filter((n) => Number.isInteger(n) && n > 0).slice(0, 50) : [];
        if (typeof msg.name !== "string" || !msg.name || !accept.length) throw new Error("Tick a check first.");
        const r = await serverRequest("record", { action, name: msg.name.slice(0, 120), accept });
        return { ok: true, state: r.state === "on" ? "on" : "off", message: str(r.message, 600) };
      }
      const name = typeof msg.name === "string" ? msg.name.trim().slice(0, 80) : "";
      const r = await serverRequest("record", { action, ...(action === "start" ? { tabId: msg.tabId } : {}), ...(name ? { name } : {}) });
      const proposed = proposedOf(r);
      // After Stop: the library page that lists the recording. Only a local file named library.html is kept.
      if (action === "stop") await chrome.storage.session.set({ library: libraryUrl(r.library) }).catch(() => {});
      return { ok: true, state: r.state === "on" ? "on" : "off", message: str(r.message, 600), ...(proposed ? { name: proposed.name, proposed: proposed.checks } : {}), ...(action === "stop" ? { library: !!libraryUrl(r.library) } : {}) };
    }
    case "openLibrary": {
      const { library } = await chrome.storage.session.get("library").catch(() => ({}));
      if (!libraryUrl(library)) throw new Error("No library page yet. Stop a recording first, or run: sap-ui-automation library --open");
      await chrome.tabs.create({ url: library });
      return { ok: true };
    }
    case "clearActivity":
      await clearActivity();
      return { ok: true };
    case "unpair":
      await chrome.storage.local.remove("pairingCode");
      reconnect();
      return { ok: true };
    case "reconnect":
      reconnect();
      return { ok: true };
    default:
      throw new Error("unknown command");
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return false;
  handlePanel(msg).then(sendResponse, (e) => sendResponse({ error: e.message || String(e) }));
  return true;
});
