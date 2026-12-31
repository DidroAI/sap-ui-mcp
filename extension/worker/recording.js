// Recording a person (PROTOCOL.md, "Recording"), and the extension's own requests to the server.

import { SERVER_TOO_OLD } from "../record.js";
import { str } from "./util.js";
import { getConfig } from "./config.js";
import { conns, owners, sendTo } from "./copies.js";

// The library page the server names after Stop: a file:// URL of a file named library.html, else "".
export function libraryUrl(u) {
  return typeof u === "string" && u.length <= 2048 && /^file:\/\/\/[^?#]*\/library\.html$/.test(u) ? u : "";
}

// The recording the server holds, from its "recording" notes: the side panel shows it, the toolbar icon
// a badge. Gone with the server: a server that ends closes its recording. recordingConn: the copy it is in.
export let recording = null;
export let recordingConn = null;
export const recordingRestored = chrome.storage.session
  .get("recording")
  .then((r) => {
    recording = r.recording || null;
    showBadge();
  })
  .catch(() => {});

// A copy's recording note. A copy that records takes the badge; that no recording runs counts only from the copy
// that recorded (another copy's "off" leaves the badge of a recording that still runs).
export function noteRecording(r, conn) {
  if (!r && recordingConn && recordingConn !== conn && conns.get(recordingConn.port) === recordingConn) return;
  setRecording(r, conn);
}

export function setRecording(r, conn = null) {
  recording = r;
  recordingConn = r ? conn : null;
  chrome.storage.session.set({ recording }).catch(() => {});
  showBadge();
}

function showBadge() {
  if (!chrome.action) return;
  const on = !!(recording && recording.state === "on");
  chrome.action.setBadgeText({ text: on ? "REC" : "" }).catch(() => {});
  if (on) chrome.action.setBadgeBackgroundColor({ color: "#b3402f" }).catch(() => {});
  chrome.action.setTitle({ title: on ? "SAP UI MCP: recording" : "SAP UI MCP" }).catch(() => {});
}

// Requests from the extension to the server ({type:"request", rid, op}), answered by {type:"reply", rid}.
const SERVER_REQUEST_MS = 90000;
export const serverPending = new Map(); // rid -> { conn, resolve, reject }
let nextRid = 0;
const NO_AGENT = "No agent is connected. Start your agent app, then try again.";

// The copy a side panel request goes to: the one that holds the tab (Start), the one recording (Stop, Add
// checks), else the first that answers such a request. Each copy lists the requests it answers in its hello:
// an older server answers none, and would leave a request without a reply.
function serverFor(op, tabId) {
  const can = (c) => !!c && conns.get(c.port) === c && c.requests.includes(op);
  const owner = Number.isInteger(tabId) ? owners.get(tabId) : null;
  if (can(owner)) return owner;
  if (can(recordingConn)) return recordingConn;
  return [...conns.values()].find(can) || null;
}

export function serverRequest(op, fields) {
  if (!conns.size) return Promise.reject(new Error(NO_AGENT));
  const conn = serverFor(op, fields.tabId);
  if (!conn) return Promise.reject(new Error(SERVER_TOO_OLD));
  const rid = ++nextRid;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (serverPending.delete(rid)) reject(new Error("The agent did not answer. Try again."));
    }, SERVER_REQUEST_MS);
    const done = (f) => (v) => {
      clearTimeout(timer);
      f(v);
    };
    serverPending.set(rid, { conn, resolve: done(resolve), reject: done(reject) });
    if (!sendTo(conn, { ...fields, type: "request", rid, op })) {
      serverPending.delete(rid);
      done(reject)(new Error(NO_AGENT));
    }
  });
}

// A reply counts only from the copy the request went to.
export function onReply(m, conn) {
  const p = serverPending.get(m.rid);
  if (!p || p.conn !== conn) return;
  serverPending.delete(m.rid);
  if (m.error && typeof m.error === "object") p.reject(new Error(str(m.error.message, 600) || "The agent refused."));
  else p.resolve(m.result && typeof m.result === "object" ? m.result : {});
}

// What the servers must know of the managed policy: IT may turn recording off. To one copy, or to all.
export async function sendSettings(conn = null) {
  const cfg = await getConfig();
  const msg = { type: "settings", recordingDisabled: cfg.recordingDisabled };
  for (const c of conn ? [conn] : [...conns.values()]) sendTo(c, msg);
}
