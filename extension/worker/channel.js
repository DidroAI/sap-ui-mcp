// The encrypted channel to a relay (PROTOCOL.md): the proofs of the pairing code, the frame keys, the frames.

export function b64(bytes) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

export async function hmacB64(code, message) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(code), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64(new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(message))));
}

export function constantTimeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const n = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < n; i++) diff |= (a.charCodeAt(i) | 0) ^ (b.charCodeAt(i) | 0);
  return diff === 0;
}

export async function deriveKeys(code, nS, nE) {
  const enc = new TextEncoder();
  const hk = await crypto.subtle.importKey("raw", enc.encode(code), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const raw = async (label) => new Uint8Array(await crypto.subtle.sign("HMAC", hk, enc.encode(`${label}|${nS}|${nE}`)));
  const [s2e, e2s] = await Promise.all([raw("sap-gui-key-s2e"), raw("sap-gui-key-e2s")]);
  const [recv, sendKey] = await Promise.all([
    crypto.subtle.importKey("raw", s2e, { name: "AES-GCM" }, false, ["decrypt"]),
    crypto.subtle.importKey("raw", e2s, { name: "AES-GCM" }, false, ["encrypt"]),
  ]);
  return { recv, send: sendKey };
}

// IV = 4 zero bytes + 8-byte big-endian counter.
function ivFor(n) {
  const iv = new Uint8Array(12);
  new DataView(iv.buffer).setBigUint64(4, BigInt(n));
  return iv;
}

// Frames are decrypted strictly in arrival order and sent strictly in call
// order, each direction with its own counter. A text frame or a frame that
// fails to decrypt closes the socket (4003) and nothing after it is obeyed.
export function makeChannel(sock, keysP) {
  let recvCount = 0;
  let sendCount = 0;
  let recvChain = Promise.resolve();
  let sendChain = Promise.resolve();
  let dead = false;
  let onPlain = null;
  let onFail = null;
  const buffered = [];
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const fail = (why) => {
    if (dead) return;
    dead = true;
    try {
      sock.close(4003, why);
    } catch {}
    if (onFail) onFail(why);
  };
  const deliver = (text) => {
    if (onPlain) onPlain(text);
    else buffered.push(text);
  };
  return {
    get dead() {
      return dead;
    },
    attach(plainHandler, failHandler) {
      onPlain = plainHandler;
      onFail = failHandler;
      if (dead) failHandler("closed");
      for (const t of buffered.splice(0)) plainHandler(t);
    },
    recv(data) {
      if (dead) return;
      if (typeof data === "string" || !(data instanceof ArrayBuffer)) {
        fail("text frame after welcome");
        return;
      }
      const n = recvCount++;
      recvChain = recvChain.then(async () => {
        if (dead) return;
        let text;
        try {
          const keys = await keysP;
          text = dec.decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: ivFor(n) }, keys.recv, data));
        } catch {
          fail("decrypt");
          return;
        }
        if (!dead) deliver(text);
      });
    },
    send(msg) {
      if (dead) return false;
      const n = sendCount++;
      const bytes = enc.encode(JSON.stringify(msg));
      sendChain = sendChain
        .then(async () => {
          if (dead) return;
          const keys = await keysP;
          const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv: ivFor(n) }, keys.send, bytes);
          if (!dead && sock.readyState === WebSocket.OPEN) sock.send(ct);
        })
        .catch(() => fail("encrypt"));
      return true;
    },
  };
}
