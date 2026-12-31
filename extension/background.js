// SAP UI MCP (sap-ui-automation's Chrome extension): MV3 service worker.
//
// Keeps the user's SAP systems (name, address, client, language, user) and
// their saved passwords, and logs on to them by filling SAP's logon page
// itself, like a password manager. Registered systems are the sites it shares.
//
// Connects to every sap-ui-automation relay on 127.0.0.1 (one per copy of the
// server: an agent app may run several, see PROTOCOL.md), proves both sides
// hold the pairing code, then runs each relay's requests with chrome.debugger
// on shared tabs only, one copy per tab. Every frame after the handshake is
// encrypted and authenticated with keys derived from the code. Nothing here
// loads or evaluates remote code: the relay can only ask for the request
// types of worker/requests.js. A password never goes to the relay: while the extension logs on
// in a tab, that tab is withdrawn from the server, and it comes back only once
// SAP's logon page is gone or its password field is empty.
//
// This file starts the worker and listens to Chrome; the rest is in worker/, a file per topic (each says
// which in its first line), and policy.js, record.js and code.js. Every file is imported statically: Chrome
// runs them all before it hands the worker an event, so a listener is never registered too late, whichever
// file it is in. No import() and no top-level await. A file imports only from files that do not import it back.

import "./worker/events.js";
import { normalizeCode } from "./code.js";
import { migrateSites } from "./worker/systems.js";
import { invalidateTargets, privateTabs, readScope } from "./worker/scope.js";
import { owners } from "./worker/copies.js";
import { attached, children } from "./worker/attachment.js";
import { scheduleRecompute, recentlyClosed, known } from "./worker/sharing.js";
import { migrateProfilePasswords } from "./worker/passwords.js";
import { checkPasswordPage } from "./worker/password-pages.js";
import { leftoversReleased, privateRestored } from "./worker/leftovers.js";
import { sendSettings } from "./worker/recording.js";
import { ensureConnected, reconnect, status } from "./worker/connection.js";
import { handlePanel } from "./worker/panel-commands.js";

const ALARM = "bridge-wake";

function onTabEvent() {
  invalidateTargets();
  scheduleRecompute();
  ensureConnected();
}

chrome.tabs.onCreated.addListener(onTabEvent);
chrome.tabs.onUpdated.addListener(onTabEvent);
// A load the debugger's events did not show (the tab was attached again in the middle of it).
chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (info.status === "complete" && attached.has(tabId) && !privateTabs.has(tabId)) checkPasswordPage(tabId);
});
chrome.tabs.onReplaced.addListener(onTabEvent);
chrome.tabs.onRemoved.addListener((tabId) => {
  recentlyClosed.add(tabId);
  onTabEvent();
});

chrome.permissions.onAdded.addListener(() => scheduleRecompute());
chrome.permissions.onRemoved.addListener(() => scheduleRecompute());

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" || area === "managed") {
    if ("pairingCode" in changes || "port" in changes) reconnect();
    if ("paused" in changes || "allowedOrigins" in changes || "sites" in changes || "systems" in changes) scheduleRecompute();
    if (area === "managed" && "recordingDisabled" in changes) sendSettings().catch(() => {});
  }
});

chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === ALARM) ensureConnected();
});

async function ensureAlarm() {
  if (!(await chrome.alarms.get(ALARM))) await chrome.alarms.create(ALARM, { periodInMinutes: 0.5 });
}

chrome.runtime.onStartup.addListener(() => {
  ensureAlarm();
  ensureConnected({ force: true });
});
// The toolbar icon opens the side panel: a column beside the page, open while the user works.
function panelOnClick() {
  if (chrome.sidePanel && chrome.sidePanel.setPanelBehavior) chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
}
panelOnClick();

chrome.runtime.onInstalled.addListener(() => {
  panelOnClick();
  ensureAlarm();
  ensureConnected({ force: true });
});

// Worker (re)start: no socket survives a restart, so release old attachments
// first, then connect.
const bootInfo = { at: Date.now(), released: [] };

const booted = (async () => {
  await ensureAlarm().catch(() => {});
  bootInfo.released = await leftoversReleased;
  await privateRestored;
  await migrateSites().catch((e) => console.warn("migrateSites", e));
  await migrateProfilePasswords().catch(() => {});
  await readScope().catch(() => {});
  await ensureConnected({ force: true });
})();

// For tests and for inspecting the worker from chrome://extensions.
globalThis.bridge = {
  booted,
  bootInfo,
  status: () => ({
    ...status,
    attached: [...attached],
    known: [...known.keys()],
    owners: Object.fromEntries([...owners].map(([t, c]) => [t, c.port])),
    children: Object.fromEntries([...children].map(([t, k]) => [t, [...k.keys()]])),
  }),
  reconnect,
  command: handlePanel,
  normalizeCode,
};
