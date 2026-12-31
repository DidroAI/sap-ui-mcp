// The connections to the relays: looking for them on the ports, the handshake, reconnecting.

import { recordingOf } from "../record.js";
import { errorOf } from "./util.js";
import { b64, hmacB64, constantTimeEqual, deriveKeys, makeChannel } from "./channel.js";
import { getConfig } from "./config.js";
import { conns, sendTo, reserved, holderOf, owners } from "./copies.js";
import { attaching, detachTab } from "./attachment.js";
import { computeAllowed, reoffer } from "./sharing.js";
import { pairWithHelper } from "./helper.js";
import { privateRestored } from "./leftovers.js";
import { onServerNote } from "./agent-view.js";
import { sendSettings, onReply, noteRecording, serverPending, recordingConn, setRecording } from "./recording.js";
import { handleRequest } from "./requests.js";

const PORT_FIRST = 47823;
const PORT_LAST = 47830;
export const EXT_VERSION = chrome.runtime.getManifest().version;

const OPEN_TIMEOUT_MS = 10000; // TCP + WebSocket upgrade; a refused port fails at once, but a slow VM took 3.6 s to open
const HELLO_TIMEOUT_MS = 4000; // relay speaks first
const WELCOME_TIMEOUT_MS = 6000;
const PING_MS = 20000;
const SILENCE_LIMIT_MS = 65000; // three pings without any frame back: drop
// Looking for a server is cheap (refused connects to 127.0.0.1): every 3 s while the worker is awake, so a server
// that just started is found within seconds. A refusal (wrong code, busy) waits up to 30 s between tries.
const MAX_BACKOFF_MS = 3000;
const MAX_REFUSED_BACKOFF_MS = 30000;
const REFUSALS = ["wrong_code", "busy"]; // a relay answered and said no: asking again at once changes nothing
const CLOSE_WAIT_MS = 3000; // a reconnect waits this long at most for the old socket to close before it looks again
// While connected, the other ports are tried every 10 s after a copy came or went, then less often, up to every
// 30 s: a copy of the server that starts later is found within the 35 s its first call waits.
const DISCOVER_MS = 10000;
const DISCOVER_MAX_MS = 30000;
// While a copy is connected, a relay that refused this pairing code (on a shared host: another user's) is asked
// again only this often; Reconnect asks it at once.
const OTHER_CODE_MS = 5 * 60 * 1000;
let connecting = null; // promise of a scan in progress
let dropping = null; // promise of a reconnect ending the old sockets: no scan until the relays saw them close
let failures = 0;
let retryTimer = null;
let nextScanAt = 0;
let pingTimer = null;
export let status = { state: "starting", port: null, ports: [] };
let discoverMs = DISCOVER_MS; // the next look at the other ports, while connected
const refusedAt = new Map(); // port -> { at, reason }: its relay said no (another code, another browser), asked again after a while

// "connected" while any copy is; its port is the first copy's.
function setStatus(state, port = null) {
  const ports = [...conns.keys()];
  status = { state, port: state === "connected" ? (ports[0] ?? port) : port, ports, at: Date.now() };
  chrome.storage.session.set({ status }).catch(() => {});
}

// One port: open, hello, auth, verify welcome, import the frame keys.
// Resolves {ok:true, socket, chan} only after the relay proved it holds the code.
function tryPort(port, code) {
  return new Promise((resolve) => {
    let sock;
    let stage = "open";
    let nS;
    let nE;
    let requests = []; // the requests the server answers, from its hello
    let version = ""; // the server's version, from its hello
    let done = false;
    const pending = []; // frames that arrive while the welcome mac is checked and the keys imported
    let timer = setTimeout(() => finish({ ok: false, reason: "not_found" }), OPEN_TIMEOUT_MS);
    const finish = (r) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (r.ok) {
        sock.onclose = sock.onerror = null;
        resolve({ ...r, socket: sock });
      } else {
        try {
          sock && sock.close();
        } catch {}
        resolve(r);
      }
    };
    const rearm = (ms) => {
      clearTimeout(timer);
      timer = setTimeout(() => finish({ ok: false, reason: "not_relay" }), ms);
    };
    try {
      sock = new WebSocket(`ws://127.0.0.1:${port}/extension`);
      sock.binaryType = "arraybuffer";
    } catch {
      finish({ ok: false, reason: "not_found" });
      return;
    }
    sock.onopen = () => {
      stage = "hello";
      rearm(HELLO_TIMEOUT_MS);
    };
    sock.onerror = () => {};
    sock.onclose = (ev) => {
      if (ev.code === 4001) return finish({ ok: false, reason: "wrong_code" });
      if (ev.code === 4002) return finish({ ok: false, reason: "busy" });
      finish({ ok: false, reason: stage === "open" ? "not_found" : "not_relay" });
    };
    sock.onmessage = async (ev) => {
      if (stage === "verifying") {
        pending.push(ev.data);
        return;
      }
      if (typeof ev.data !== "string") return finish({ ok: false, reason: stage === "auth" ? "untrusted" : "not_relay" });
      let m;
      try {
        m = JSON.parse(ev.data);
      } catch {
        return finish({ ok: false, reason: "not_relay" });
      }
      if (stage === "hello") {
        if (!m || m.type !== "hello" || m.v !== 1 || typeof m.nonce !== "string" || m.nonce.length < 16 || m.nonce.length > 64) {
          return finish({ ok: false, reason: "not_relay" });
        }
        stage = "auth";
        nS = m.nonce;
        requests = Array.isArray(m.requests) ? m.requests.filter((x) => typeof x === "string").slice(0, 20) : [];
        version = typeof m.version === "string" ? m.version.slice(0, 40) : "";
        nE = b64(crypto.getRandomValues(new Uint8Array(16)));
        const mac = await hmacB64(code, `sap-gui-ext|${nS}|${nE}`);
        if (done) return;
        sock.send(JSON.stringify({ type: "auth", nonce: nE, mac, extensionVersion: EXT_VERSION, userAgent: navigator.userAgent }));
        rearm(WELCOME_TIMEOUT_MS);
        return;
      }
      if (stage === "auth") {
        if (m && m.type === "refused") return finish({ ok: false, reason: m.reason === "busy" ? "busy" : "wrong_code" });
        // Anything but a welcome before the welcome (a request, say) means
        // this is not a relay we will obey.
        if (!m || m.type !== "welcome" || typeof m.mac !== "string") return finish({ ok: false, reason: "untrusted" });
        stage = "verifying";
        const want = await hmacB64(code, `sap-gui-srv|${nS}|${nE}`);
        if (!constantTimeEqual(want, m.mac)) return finish({ ok: false, reason: "untrusted" });
        let keys;
        try {
          keys = await deriveKeys(code, nS, nE);
        } catch {
          return finish({ ok: false, reason: "untrusted" });
        }
        if (done) return;
        // From here on every frame goes through the channel, in order.
        const c = makeChannel(sock, Promise.resolve(keys));
        sock.onmessage = (e) => c.recv(e.data);
        for (const d of pending.splice(0)) c.recv(d);
        finish({ ok: true, chan: c, requests, version });
      }
    };
  });
}

const STATUS_RANK = { not_found: 0, not_relay: 0, busy: 1, untrusted: 2, wrong_code: 3, tampered: 4 };

// Tries every port at once (a refused connect on Windows takes a second or two) and keeps a connection to each
// copy of the server that answers. A port connected already is not asked again; one whose relay said no (another
// browser holds it, another pairing code) only after MAX_REFUSED_BACKOFF_MS, or OTHER_CODE_MS for another code
// while a copy is connected. Only Reconnect asks them at once (it forgets the refusals).
async function scan({ helperTried = false } = {}) {
  let cfg = await getConfig();
  if (!cfg.code && !cfg.codeManaged && !helperTried) {
    // Paired by the helper, if it is installed: the user copies nothing.
    helperTried = true;
    if ((await pairWithHelper()).ok) cfg = await getConfig();
  }
  if (!cfg.code) {
    setStatus(cfg.codeManagedInvalid ? "bad_managed_code" : "no_code");
    return false;
  }
  if (!conns.size) setStatus("searching");
  const range = [];
  for (let p = PORT_FIRST; p <= PORT_LAST; p++) range.push(p);
  const now = Date.now();
  const wanted = cfg.port ? [cfg.port] : range;
  const waitFor = (x) => (x.reason === "wrong_code" && conns.size ? OTHER_CODE_MS : MAX_REFUSED_BACKOFF_MS);
  const ports = wanted.filter((p) => !conns.has(p) && !(refusedAt.has(p) && now - refusedAt.get(p).at < waitFor(refusedAt.get(p))));
  const tried = await Promise.all(ports.map(async (port) => ({ port, r: await tryPort(port, cfg.code) })));
  let worst = { reason: "not_found", port: null };
  const worse = (reason, port) => {
    if ((STATUS_RANK[reason] ?? 0) > (STATUS_RANK[worst.reason] ?? 0)) worst = { reason, port };
  };
  for (const { port, r } of tried) {
    if (r.ok) {
      if (await adopt(r, port)) continue;
      try {
        r.socket.close();
      } catch {}
      // A frame right after the welcome failed to decrypt (or the socket died): not obeyed.
      if (r.chan.dead) worse("tampered", port);
      continue;
    }
    if (REFUSALS.includes(r.reason)) refusedAt.set(port, { at: Date.now(), reason: r.reason });
    else refusedAt.delete(port);
    worse(r.reason, port);
  }
  // A port not asked again yet still says why it refused.
  for (const p of wanted) if (!ports.includes(p) && !conns.has(p) && refusedAt.has(p)) worse(refusedAt.get(p).reason, p);
  if (conns.size) {
    setStatus("connected");
    return true;
  }
  if (worst.reason === "wrong_code" && !cfg.codeManaged && !helperTried) {
    // The machine's code changed (a new pairing file): the helper knows the new one.
    const before = cfg.code;
    if ((await pairWithHelper()).ok && (await getConfig()).code !== before) {
      refusedAt.clear();
      return scan({ helperTried: true });
    }
  }
  setStatus(worst.reason === "not_relay" ? "not_found" : worst.reason, worst.port);
  return false;
}

async function adopt(r, port) {
  const sock = r.socket;
  if (sock.readyState !== WebSocket.OPEN || r.chan.dead || conns.has(port)) return false;
  const conn = { port, ws: sock, chan: r.chan, requests: r.requests || [], version: r.version || "", agent: "", lastHeard: Date.now(), told: new Map() };
  conns.set(port, conn);
  refusedAt.delete(port);
  discoverMs = DISCOVER_MS;
  sock.onclose = (ev) => {
    // The channel closes the socket itself when a frame fails to decrypt.
    if (r.chan.dead) return teardown(conn, "tampered", false);
    teardown(conn, ev.code === 4001 ? "wrong_code" : ev.code === 4002 ? "busy" : "disconnected", ev.code === 4001 || ev.code === 4002);
  };
  sock.onerror = () => {};
  setStatus("connected");
  startPings();
  // The relay asks for "tabs" itself; start the diff from the current set.
  try {
    conn.told = new Map((await computeAllowed()).allowed);
  } catch {
    conn.told = new Map();
  }
  // Frames decrypted so far (and from now on) are handled in order. A frame
  // that fails to decrypt: nothing after it is obeyed, its tabs are released.
  r.chan.attach(
    (data) => onRelayMessage(conn, data),
    () => teardown(conn, "tampered", false),
  );
  await sendSettings(conn).catch(() => {});
  return true;
}

// One timer pings every copy; a copy silent for three pings is dropped.
function startPings() {
  if (pingTimer) return;
  pingTimer = setInterval(() => {
    for (const c of conns.values()) {
      if (Date.now() - c.lastHeard > SILENCE_LIMIT_MS) c.ws.close(4004, "no pong");
      else sendTo(c, { type: "ping" });
    }
  }, PING_MS);
}

function onRelayMessage(conn, data) {
  conn.lastHeard = Date.now();
  let m;
  try {
    m = JSON.parse(data);
  } catch {
    return;
  }
  if (!m || m.type === "pong") return;
  if (m.type === "reply") return onReply(m, conn);
  if (m.type === "recording") return noteRecording(recordingOf(m), conn);
  if (!Number.isInteger(m.id)) return onServerNote(m, conn);
  privateRestored.then(() => handleRequest(m, conn)).then(
    (result) => sendTo(conn, { id: m.id, result }),
    (e) => sendTo(conn, { id: m.id, error: errorOf(e) }),
  );
}

// A copy's socket is gone (closed, or dropped for a reconnect): nothing waits on it any more, and the tabs it
// held are released (its CDP client went with the socket) and offered to the other copies.
async function dropConnection(conn) {
  if (conns.get(conn.port) === conn) conns.delete(conn.port);
  for (const [rid, p] of [...serverPending]) {
    if (p.conn !== conn) continue;
    serverPending.delete(rid);
    p.reject(new Error("The agent disconnected."));
  }
  if (recordingConn === conn) setRecording(null);
  if (!conns.size) {
    clearInterval(pingTimer);
    pingTimer = null;
  }
  for (const [tabId, r] of [...reserved]) {
    if (r.conn !== conn) continue;
    reserved.delete(tabId);
    if (!holderOf(tabId)) reoffer(tabId, conn);
  }
  for (const [tabId, owner] of [...owners]) {
    if (owner !== conn) continue;
    // An attach still on its way ends first: the tab is not left attached for a copy that is gone.
    if (attaching.has(tabId)) await attaching.get(tabId).catch(() => {});
    if (owners.get(tabId) !== conn) continue;
    await detachTab(tabId, true);
    reoffer(tabId, conn);
  }
}

async function teardown(conn, state, refused) {
  if (conns.get(conn.port) !== conn) return;
  await dropConnection(conn);
  discoverMs = DISCOVER_MS;
  if (refused) refusedAt.set(conn.port, { at: Date.now(), reason: state });
  if (conns.size) setStatus("connected");
  else setStatus(state, state === "tampered" ? conn.port : null);
  failures = 0;
  // Looked for again soon: the copy may come back (a restart), and another may still be there.
  scheduleRetry(refused && !conns.size);
}

function scheduleRetry(refused = false) {
  failures++;
  later(refused ? MAX_REFUSED_BACKOFF_MS : Math.min(MAX_BACKOFF_MS, 1000 * 2 ** Math.min(failures - 1, 5)));
}

// The next look for servers, in ms.
function later(delay) {
  nextScanAt = Date.now() + delay;
  clearTimeout(retryTimer);
  retryTimer = setTimeout(() => ensureConnected(), delay);
}

// Looks for servers: at once when forced (a user action, a settings change), else when the next look is due.
// While a copy is connected, the other ports are looked at every DISCOVER_MS to DISCOVER_MAX_MS.
export function ensureConnected({ force = false } = {}) {
  // The relays still hold the old sockets: a scan now would be refused as busy, and wait 30 s.
  if (dropping) return dropping.then(() => ensureConnected({ force }));
  if (connecting) return connecting;
  if (!force && Date.now() < nextScanAt) return Promise.resolve(conns.size > 0);
  clearTimeout(retryTimer);
  const before = conns.size;
  connecting = scan()
    .catch((e) => {
      console.warn("scan", e);
      return false;
    })
    .then((ok) => {
      connecting = null;
      if (ok) {
        failures = 0;
        // Nothing new: the next look waits longer (each closed port is a failed connect in the worker's console).
        const delay = discoverMs;
        if (conns.size === before) discoverMs = Math.min(DISCOVER_MAX_MS, Math.round(discoverMs * 1.5));
        later(delay);
      } else scheduleRetry(REFUSALS.includes(status.state));
      return ok;
    });
  return connecting;
}

// Reconnect (the side panel, a new pairing code or port): every copy is dropped, then every port is tried again.
export async function reconnect() {
  if (!dropping)
    dropping = dropForReconnect()
      .catch((e) => console.warn("reconnect", e))
      .finally(() => (dropping = null));
  await dropping;
  failures = 0;
  nextScanAt = 0;
  refusedAt.clear();
  return ensureConnected({ force: true });
}

// Ends every connection for a reconnect, and waits until the old sockets closed: until then a relay
// refuses the next connection as busy (one extension at a time).
async function dropForReconnect() {
  // A scan in flight ends first: a socket it adopts is dropped too, so the next one uses the new settings.
  if (connecting) await connecting;
  const all = [...conns.values()];
  const closed = all.map((c) => socketClosed(c.ws, CLOSE_WAIT_MS));
  for (const c of all) {
    // Out of conns before the close: the socket's close event is not taken for a lost server (teardown).
    await dropConnection(c);
    try {
      c.ws.close(1000, "reconnect");
    } catch {}
  }
  await Promise.all(closed);
}

// Resolves when the socket closed, or after ms (a relay that never answers the close).
function socketClosed(s, ms) {
  return new Promise((resolve) => {
    if (s.readyState === WebSocket.CLOSED) return resolve();
    const t = setTimeout(resolve, ms);
    s.addEventListener("close", () => {
      clearTimeout(t);
      resolve();
    });
  });
}
