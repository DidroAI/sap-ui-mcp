// The connected copies of the server, and which of them holds a tab.

import { rpcError } from "./util.js";

// One connection per copy of the server that answers on the ports: an agent app may run several (the
// Claude desktop app runs one per chat and agent panel), and each of them sees the extension. By port:
// { port, ws, chan, requests, version, agent, lastHeard, told: Map tabId -> Tab the relay was told about }.
export const conns = new Map();

// One copy drives a tab at a time: the copy whose relay attached it, until it lets go (its Playwright left,
// or the copy stopped). Two copies never send commands to one tab.
export const owners = new Map(); // tabId -> conn
// A tab a copy logged on in (or got again for SAP's logon page) is that copy's to take first: tabId ->
// { conn, until }, until is Infinity while the tab is held back, then RESERVE_MS after it is shared.
export const reserved = new Map();

// Sends to one copy's relay; false when that copy is gone (closed, or dropped for a reconnect).
export function sendTo(conn, msg) {
  if (!conn || conns.get(conn.port) !== conn || conn.ws.readyState !== WebSocket.OPEN) return false;
  return conn.chan.send(msg);
}

// The copy that holds a tab, or reserved it and may still take it first; null when the tab is free.
export function holderOf(tabId) {
  const live = (c) => !!c && conns.get(c.port) === c;
  const owner = owners.get(tabId);
  if (live(owner)) return owner;
  const r = reserved.get(tabId);
  return r && live(r.conn) && Date.now() < r.until ? r.conn : null;
}

// What a copy hears when it asks for a tab another copy holds: the tab is not shared with it (an older
// relay then does not try again), and which copy has it.
export function heldByOther(tabId, other) {
  const e = rpcError(`tab ${tabId} is not shared with this copy of sap-ui-automation: another copy (port ${other.port}) uses it. One copy drives a tab at a time.`);
  e.reason = "other_copy";
  e.copy = other.port;
  return e;
}
