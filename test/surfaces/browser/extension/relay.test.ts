/**
 * The relay between the server and the extension (src/surfaces/browser/extension/relay.ts, wired up in index.ts):
 * waiting for the extension, the handshake and its encrypted channel, the side panel's notes, closing,
 * and the CDP it serves Playwright on the extension's tabs. The extension is played by
 * test/helpers/extension-fake.ts; the pairing code itself is in pairing.test.ts.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { createServer, request } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { noSessionHint } from "../../../../src/surfaces/browser/chrome.js";
import { elsewhereHint, elsewhereStep, extensionDoctor, heldElsewhere, extensionEndpoint, extensionRelay, otherCopies, panelRecording, stopExtensionRelay, versionAtLeast } from "../../../../src/surfaces/browser/extension/index.js";
import { installNativeHost } from "../../../../src/surfaces/browser/extension/native.js";
import { FrameCipher, hmac, sessionKey } from "../../../../src/surfaces/browser/extension/pairing.js";
import { ExtensionRelay, type ExtensionTab } from "../../../../src/surfaces/browser/extension/relay.js";
import { WebSocket } from "../../../../src/surfaces/browser/extension/ws.js";
import { Client, CODE, EXT_ORIGIN, FakeExtension, type Msg, realTab, UA } from "../../../helpers/extension-fake.js";
import { SERVER_VERSION } from "../../../../src/core/version.js";

/** A CDP client, as Playwright would be. */
class Cdp {
  private id = 0;
  constructor(readonly client: Client) {}
  static async connect(url: string): Promise<Cdp> {
    return new Cdp(await Client.connect(url));
  }
  async call(method: string, params: Msg = {}, sessionId?: string): Promise<Msg> {
    const id = ++this.id;
    this.client.send({ id, method, params, ...(sessionId ? { sessionId } : {}) });
    return this.client.next((m) => m.id === id);
  }
  event(method: string, ms?: number): Promise<Msg> {
    return this.client.next((m) => m.method === method && m.id === undefined, ms);
  }
}


const TAB5: ExtensionTab = { tabId: 5, targetId: "T5", url: "https://sap.example/ui", title: "SAP Easy Access" };
const TAB7: ExtensionTab = { tabId: 7, targetId: "T7", url: "https://sap.example/fiori", title: "Home", openerTabId: 5 };

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanup.splice(0).reverse()) await c();
});

async function startRelay(options: { authTimeoutMs?: number; requestTimeoutMs?: number } = {}): Promise<ExtensionRelay> {
  const relay = new ExtensionRelay({ code: CODE, port: 0, ...options });
  await relay.start();
  cleanup.push(() => relay.close());
  return relay;
}

/** A relay, a paired extension with tabs 5 and 7, and a CDP client with root auto-attach on. */
async function attachedSetup(options: { requestTimeoutMs?: number } = {}): Promise<{ relay: ExtensionRelay; ext: FakeExtension; cdp: Cdp }> {
  const relay = await startRelay(options);
  const ext = await FakeExtension.connect(relay, [TAB5, TAB7]);
  const cdp = await Cdp.connect(relay.cdpUrl);
  await cdp.call("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
  await cdp.event("Target.attachedToTarget");
  await cdp.event("Target.attachedToTarget");
  return { relay, ext, cdp };
}

function refusedStatus(url: string, origin?: string): Promise<string> {
  return Client.connect(url, origin).then(
    (c) => {
      c.close();
      return "connected";
    },
    (e: Error) => e.message,
  );
}

describe("waiting for the extension (index.ts)", () => {
  test("a wrong code ends doctor's wait at once, not the server's; the right one gives the CDP endpoint", async () => {
    const free = createServer().listen(0, "127.0.0.1");
    await new Promise((r) => free.once("listening", r));
    const port = (free.address() as { port: number }).port;
    await new Promise((r) => free.close(r));
    const env = { SAP_EXTENSION_CODE: CODE, SAP_EXTENSION_PORT: String(port) };
    try {
      const relay = await extensionRelay(env);
      // The relay's hello names this server's version, not a fixed one.
      const raw = await Client.connect(`ws://127.0.0.1:${port}/extension`, EXT_ORIGIN);
      expect((await raw.next((m) => m.type === "hello")).version).toBe(SERVER_VERSION);
      raw.ws.close();
      const t0 = Date.now();
      // No grace here (on a shared host doctor waits 12 s first: the next test).
      const doctor = extensionDoctor(env, 20_000, 0);
      // Any local program can send a bad auth: the server's own wait goes on.
      const server = extensionEndpoint(env, 20_000);
      const refused = await FakeExtension.connect(relay, [], "ZZZZZ-ZZZZZ-ZZZZZ-ZZZZZ-ZZZZZ-Z").catch((e) => e.answer);
      expect(refused.reason).toBe("code");
      expect((await doctor)[0]?.detail).toContain("another pairing code");
      // A generous bound: doctor would wait 20 s for an extension; the refusal ends that wait in milliseconds.
      expect(Date.now() - t0).toBeLessThan(3000);
      const ext = await FakeExtension.connect(relay);
      const endpoint = await server;
      expect(endpoint.url).toBe(relay.cdpUrl);
      expect(endpoint.from).toContain(`port ${port}`);
      expect(endpoint.kind).toBe("extension");
      ext.client.close();
    } finally {
      await stopExtensionRelay();
    }
  });
});

describe("doctor on a shared host (#314)", () => {
  test("another user's extension, refused with its own code, does not end doctor's wait while this user's may still come", async () => {
    const free = createServer().listen(0, "127.0.0.1");
    await new Promise((r) => free.once("listening", r));
    const port = (free.address() as { port: number }).port;
    await new Promise((r) => free.close(r));
    const env = { SAP_EXTENSION_CODE: CODE, SAP_EXTENSION_PORT: String(port) };
    try {
      const relay = await extensionRelay(env);
      const doctor = extensionDoctor(env, 20_000, 2_000);
      const refused = await FakeExtension.connect(relay, [], "ZZZZZ-ZZZZZ-ZZZZZ-ZZZZZ-ZZZZZ-Z").catch((e) => e.answer);
      expect(refused.reason).toBe("code");
      await new Promise((r) => setTimeout(r, 500));
      const ext = await FakeExtension.connect(relay);
      const checks = await doctor;
      expect(checks[0]).toMatchObject({ ok: true, check: "Chrome extension" });
      ext.client.close();
    } finally {
      await stopExtensionRelay();
    }
  });
});

describe("the relay's wiring (index.ts)", () => {
  async function freePort(): Promise<number> {
    const free = createServer().listen(0, "127.0.0.1");
    await new Promise((r) => free.once("listening", r));
    const port = (free.address() as { port: number }).port;
    await new Promise((r) => free.close(r));
    return port;
  }

  test("a relay started again hears the recorder once: the stopped one's subscription ends", async () => {
    const listeners = new Set<(note: never) => void>();
    const recorder = { onChange: (f: (note: never) => void) => (listeners.add(f), () => void listeners.delete(f)), refusePerson: undefined };
    const env = { SAP_EXTENSION_CODE: CODE, SAP_EXTENSION_PORT: String(await freePort()) };
    try {
      panelRecording(async () => ({ state: "off" }) as never, recorder);
      expect(listeners.size).toBe(1);
      await extensionRelay(env);
      expect(listeners.size).toBe(2);
      await stopExtensionRelay();
      expect(listeners.size).toBe(1);
      await extensionRelay(env);
      panelRecording(async () => ({ state: "off" }) as never, recorder);
      expect(listeners.size).toBe(2);
    } finally {
      await stopExtensionRelay();
    }
  });

  test.skipIf(process.platform !== "linux")("doctor asks the helper installed for its own environment", async () => {
    const home = await mkdtemp(join(tmpdir(), "sap-ext-doctor-"));
    cleanup.push(() => rm(home, { recursive: true, force: true }));
    const config = join(home, ".config");
    await mkdir(join(config, "google-chrome"), { recursive: true });
    installNativeHost({ platform: "linux", home, env: { XDG_CONFIG_HOME: config }, exists: (p) => !/^\/(?:usr|opt|snap)\//.test(p) && existsSync(p) });
    const env = { SAP_EXTENSION_CODE: CODE, SAP_EXTENSION_PORT: String(await freePort()), XDG_CONFIG_HOME: config };
    try {
      const ext = await FakeExtension.connect(await extensionRelay(env));
      const helper = (await extensionDoctor(env, 5000)).find((c) => c.check === "Extension helper");
      expect(helper?.ok).toBe(true);
      ext.client.close();
    } finally {
      await stopExtensionRelay();
    }
  });
});

describe("encrypted channel", () => {
  test("frames open only in order, with the right key", () => {
    const key = sessionKey(CODE, "sap-gui-key-s2e", "nS", "nE");
    const a = new FrameCipher(key);
    const b = new FrameCipher(key);
    const f1 = a.seal('{"n":1}');
    const f2 = a.seal('{"n":2}');
    expect(f1.toString("utf8")).not.toContain("n");
    expect(() => new FrameCipher(key).open(f2)).toThrow(); // out of order
    expect(b.open(f1)).toBe('{"n":1}');
    expect(b.open(f2)).toBe('{"n":2}');
    expect(() => new FrameCipher(sessionKey(CODE, "sap-gui-key-e2s", "nS", "nE")).open(a.seal("x"))).toThrow(); // other direction's key
    expect(sessionKey(CODE, "sap-gui-key-s2e", "nS", "nE").equals(sessionKey(CODE, "sap-gui-key-s2e", "nS", "nE2"))).toBe(false);
  });
  test("after welcome the relay sends only sealed binary frames", async () => {
    const relay = await startRelay();
    const ext = await FakeExtension.connect(relay);
    const raw: { binary: boolean }[] = [];
    ext.client.ws.on("message", (_d, isBinary) => raw.push({ binary: isBinary }));
    ext.send({ type: "ping" });
    await ext.client.next((m) => m.type === "pong");
    expect(raw).toEqual([{ binary: true }]);
  });
  test("a text frame after welcome closes the socket (4003)", async () => {
    const relay = await startRelay();
    const ext = await FakeExtension.connect(relay);
    ext.client.ws.send(JSON.stringify({ type: "ping" }));
    expect((await ext.client.closed).code).toBe(4003);
    expect(relay.extensionInfo().connected).toBe(false);
  });
  test("a tampered frame closes the socket (4003)", async () => {
    const relay = await startRelay();
    const ext = await FakeExtension.connect(relay);
    const forged = new FrameCipher(sessionKey(CODE, "sap-gui-key-e2s", "other", "nonces")).seal(JSON.stringify({ type: "ping" }));
    ext.client.ws.send(forged, { binary: true });
    expect((await ext.client.closed).code).toBe(4003);
  });
  test("a process in the middle that passes the handshake through cannot inject frames", async () => {
    // The middle sees hello, auth and welcome, but not the code: it cannot derive the session keys.
    const relay = await startRelay();
    const middle = await Client.connect(`ws://127.0.0.1:${relay.port}/extension`, EXT_ORIGIN);
    const hello = await middle.next((m) => m.type === "hello");
    const nE = Buffer.from("extension-nonce!").toString("base64");
    middle.send({ type: "auth", nonce: nE, mac: hmac(CODE, "sap-gui-ext", hello.nonce, nE) }); // the real extension's auth, passed through
    expect((await middle.next((m) => m.type === "welcome")).type).toBe("welcome");
    middle.ws.send(new FrameCipher(sessionKey("WRONG-WRONG-WRONG-WRONG-WRONG-W", "sap-gui-key-e2s", hello.nonce, nE)).seal(JSON.stringify({ id: 1, result: {} })), { binary: true });
    expect((await middle.closed).code).toBe(4003);
  });
});

describe("the side panel's notes", () => {
  test("who the agent is, on every connection, and each step it takes", async () => {
    const relay = await startRelay();
    relay.setPanel({ agent: "Codex", policy: { write: "off", blocked: ["SE38"] } });
    const ext = await FakeExtension.connect(relay);
    expect(await ext.client.next((m) => m.type === "panel")).toMatchObject({ agent: "Codex", policy: { write: "off", blocked: ["SE38"] } });
    relay.tell({ state: "ran", do: "set", label: "Order", value: "4711" });
    const note = await ext.client.next((m) => m.type === "activity");
    // A note, not a request: the extension owes no answer.
    expect(note).toMatchObject({ state: "ran", do: "set", label: "Order", value: "4711" });
    expect(note.id).toBeUndefined();
  });
  test("a step without an extension is dropped", async () => {
    const relay = await startRelay();
    expect(() => relay.tell({ state: "ran", do: "key", value: "0" })).not.toThrow();
  });
});

describe("closing the relay", () => {
  test("a paired extension gets a close frame (1001), and a waitForExtension in progress answers false at once", async () => {
    const relay = new ExtensionRelay({ code: CODE, port: 0 });
    await relay.start();
    const ext = await FakeExtension.connect(relay);
    const relay2 = new ExtensionRelay({ code: CODE, port: 0 });
    await relay2.start();
    const waiting = relay2.waitForExtension(60_000);
    const t0 = Date.now();
    await Promise.all([relay.close(), relay2.close()]);
    expect(await waiting).toBe(false);
    // A generous bound: the wait was for 60 s; the close answers it in milliseconds.
    expect(Date.now() - t0).toBeLessThan(2000);
    expect((await ext.client.closed).code).toBe(1001);
  });
  test("an extension that does not answer the close frame is cut after a short wait", async () => {
    const relay = new ExtensionRelay({ code: CODE, port: 0 });
    await relay.start();
    const ext = await FakeExtension.connect(relay);
    const server = [...(relay as unknown as { sockets: Set<WebSocket> }).sockets];
    expect(server).toHaveLength(1);
    // The peer reads nothing more: it never answers the close frame.
    (ext.client.ws as unknown as { _socket: { pause(): void } })._socket.pause();
    const t0 = Date.now();
    await relay.close();
    const took = Date.now() - t0;
    expect(took).toBeGreaterThanOrEqual(200);
    // The relay's grace is 250 ms; without the cut, the socket would wait 30 s for the close frame (ws's own
    // timeout). The bound is generous for a busy machine; the CLOSED state below is what shows the cut.
    expect(took).toBeLessThan(3000);
    for (let i = 0; i < 50 && server[0]!.readyState !== 3; i++) await new Promise((r) => setTimeout(r, 10));
    expect(server[0]!.readyState).toBe(3); // CLOSED: cut, not left closing
    ext.client.ws.terminate();
  });
});

describe("handshake", () => {
  test("an oversized frame before auth closes the socket (1009)", async () => {
    const relay = await startRelay();
    const c = await Client.connect(`ws://127.0.0.1:${relay.port}/extension`, EXT_ORIGIN);
    await c.next((m) => m.type === "hello");
    c.ws.send("x".repeat(5000));
    expect((await c.closed).code).toBe(1009);
  });
  test("a frame header past the pre-auth limit closes the socket before its body comes (review, 2026-11-24)", async () => {
    const relay = await startRelay();
    const sock = connect(relay.port, "127.0.0.1");
    await new Promise<void>((r) => sock.once("connect", () => r()));
    const got: Buffer[] = [];
    sock.on("data", (d: Buffer) => got.push(d));
    const ended = new Promise<void>((r) => sock.once("close", () => r()));
    sock.write(
      `GET /extension HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${randomBytes(16).toString("base64")}\r\nSec-WebSocket-Version: 13\r\nOrigin: ${EXT_ORIGIN}\r\n\r\n`,
    );
    await new Promise((r) => setTimeout(r, 100));
    // A masked text frame that says 10 MB follow; only its header is sent.
    const header = Buffer.alloc(14);
    header[0] = 0x81;
    header[1] = 0x80 | 127;
    header.writeUInt32BE(0, 2);
    header.writeUInt32BE(10 * 1024 * 1024, 6);
    sock.write(header);
    await Promise.race([ended, new Promise((_, no) => setTimeout(() => no(new Error("socket still open")), 2000))]);
    // The close frame carries 1009.
    const all = Buffer.concat(got);
    const close = all.indexOf(Buffer.from([0x88]), all.indexOf("\r\n\r\n") + 4);
    expect(close).toBeGreaterThan(0);
    expect(all.readUInt16BE(close + 2)).toBe(1009);
  });
  test("a paired extension may send frames past the pre-auth limit", async () => {
    const relay = await startRelay();
    const ext = await FakeExtension.connect(relay);
    ext.send({ type: "ping", pad: "x".repeat(200_000) });
    expect(await ext.client.next((m) => m.type === "pong")).toEqual({ type: "pong" });
  });
  test("a path the URL parser refuses is a 400, and the relay keeps running (review, 2026-11-24)", async () => {
    const relay = await startRelay();
    const answer = await new Promise<string>((resolve) => {
      const sock = connect(relay.port, "127.0.0.1", () =>
        sock.write(`GET // HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${randomBytes(16).toString("base64")}\r\nSec-WebSocket-Version: 13\r\n\r\n`),
      );
      let text = "";
      sock.on("data", (d: Buffer) => (text += d.toString()));
      sock.on("close", () => resolve(text));
    });
    expect(answer).toStartWith("HTTP/1.1 400");
    const ext = await FakeExtension.connect(relay);
    ext.send({ type: "ping" });
    expect(await ext.client.next((m) => m.type === "pong")).toEqual({ type: "pong" });
  });
  test("at most 4 sockets wait for their auth at once", async () => {
    const relay = await startRelay();
    const open = await Promise.all([1, 2, 3, 4].map(() => Client.connect(`ws://127.0.0.1:${relay.port}/extension`, EXT_ORIGIN)));
    expect(await refusedStatus(`ws://127.0.0.1:${relay.port}/extension`, EXT_ORIGIN)).toContain("503");
    open[0]?.close();
    await open[0]?.closed;
    await new Promise((r) => setTimeout(r, 50));
    const fifth = await Client.connect(`ws://127.0.0.1:${relay.port}/extension`, EXT_ORIGIN);
    expect((await fifth.next()).type).toBe("hello");
    for (const c of [...open.slice(1), fifth]) c.close();
  });
  test("a paired extension is welcomed with the server's own mac, and pings are answered", async () => {
    const relay = await startRelay();
    expect(relay.extensionInfo()).toMatchObject({ connected: false, attempts: 0 });
    const waiting = relay.waitForExtension(3000);
    const ext = await FakeExtension.connect(relay);
    expect(await waiting).toBe(true);
    expect(relay.extensionInfo()).toMatchObject({ connected: true, extensionVersion: "0.1.0", userAgent: UA, attempts: 1 });
    ext.send({ type: "ping" });
    expect(await ext.client.next((m) => m.type === "pong")).toEqual({ type: "pong" });
  });
  test("a wrong code is refused (4001) and recorded", async () => {
    const relay = await startRelay();
    const err = await FakeExtension.connect(relay, [], "ZZZZZ-ZZZZZ-ZZZZZ-ZZZZZ-ZZZZZ-Z").catch((e) => e);
    expect(err.answer).toEqual({ type: "refused", reason: "code" });
    expect((await err.client.closed).code).toBe(4001);
    expect(relay.extensionInfo()).toMatchObject({ connected: false, lastRefusal: "code", attempts: 1 });
    expect(await relay.waitForExtension(50)).toBe(false);
  });
  test("no Origin, or a web page's Origin, is refused before any handshake", async () => {
    const relay = await startRelay();
    expect(await refusedStatus(`ws://127.0.0.1:${relay.port}/extension`)).toContain("403");
    expect(await refusedStatus(`ws://127.0.0.1:${relay.port}/extension`, "http://evil")).toContain("403");
    expect(relay.extensionInfo().attempts).toBe(0);
  });
  test("a second paired extension is refused as busy (4002)", async () => {
    const relay = await startRelay();
    await FakeExtension.connect(relay);
    const err = await FakeExtension.connect(relay).catch((e) => e);
    expect(err.answer).toEqual({ type: "refused", reason: "busy" });
    expect((await err.client.closed).code).toBe(4002);
    expect(relay.extensionInfo()).toMatchObject({ connected: true, lastRefusal: "busy" });
  });
  test("an extension that reconnects is not refused as busy while its old socket still closes (SAP-114)", async () => {
    const relay = await startRelay();
    const old = await FakeExtension.connect(relay);
    // The old socket sends its close and reads nothing more: the relay holds it closing, not closed.
    const raw = (old.client.ws as unknown as { _socket: { pause(): void; destroy(): void } })._socket;
    raw.pause();
    old.client.ws.close(1000, "reconnect");
    const held = () => (relay as unknown as { ext?: { ws: { readyState: number } } }).ext?.ws.readyState;
    for (let i = 0; i < 500 && held() === WebSocket.OPEN; i++) await new Promise((r) => setTimeout(r, 10));
    expect(held()).toBe(2); // CLOSING
    const fresh = await FakeExtension.connect(relay);
    expect(relay.extensionInfo()).toMatchObject({ connected: true });
    expect(relay.extensionInfo().lastRefusal).toBeUndefined();
    // The old socket's close, when it comes, does not end the new extension.
    raw.destroy();
    await old.client.closed;
    expect(await relay.waitForExtension(50)).toBe(true);
    fresh.client.ws.close();
  });
  test("a late frame from an extension the relay closed does not answer the next extension's request", async () => {
    const relay = await startRelay();
    const old = await FakeExtension.connect(relay);
    // The old extension reads nothing more, so it does not answer the relay's close: its socket stays closing.
    const raw = (old.client.ws as unknown as { _socket: { pause(): void; resume(): void } })._socket;
    raw.pause();
    old.client.ws.send(JSON.stringify({ type: "ping" })); // a text frame: the relay closes with 4003
    const internal = relay as unknown as { ext?: { ws: WebSocket }; request(type: string, fields?: Msg): Promise<unknown> };
    for (let i = 0; i < 500 && internal.ext?.ws.readyState === WebSocket.OPEN; i++) await new Promise((r) => setTimeout(r, 10));
    const oldSocket = internal.ext?.ws;
    expect(oldSocket?.readyState).toBe(2); // CLOSING
    const fresh = await FakeExtension.connect(relay);
    fresh.onCdp = () => new Promise(() => {}); // the new extension has not answered yet
    let answer: unknown = "pending";
    void internal.request("cdp", { method: "Runtime.evaluate" }).then((r) => (answer = r), (e: Error) => (answer = e.message));
    await fresh.client.next((m) => m.type === "cdp");
    // The old extension's late answer to the same id, sealed with its own keys, then its close.
    old.send({ id: 1, result: { result: "stale" } });
    old.client.ws.close();
    raw.resume();
    for (let i = 0; i < 500 && oldSocket?.readyState !== 3; i++) await new Promise((r) => setTimeout(r, 10));
    expect(oldSocket?.readyState).toBe(3); // CLOSED
    expect(answer).toBe("pending");
    expect(relay.extensionInfo()).toMatchObject({ connected: true });
    fresh.client.ws.close();
  });
  test("no auth within the timeout closes with 4000", async () => {
    const relay = await startRelay({ authTimeoutMs: 100 });
    const c = await Client.connect(`ws://127.0.0.1:${relay.port}/extension`, EXT_ORIGIN);
    expect((await c.next()).type).toBe("hello");
    expect((await c.closed).code).toBe(4000);
  });
  test("the CDP endpoint: wrong secret 404, Origin 403, other paths 404, plain HTTP 404", async () => {
    const relay = await startRelay();
    await FakeExtension.connect(relay);
    expect(await refusedStatus(`ws://127.0.0.1:${relay.port}/cdp/${"0".repeat(64)}`)).toContain("404");
    expect(await refusedStatus(relay.cdpUrl, "http://evil")).toContain("403");
    expect(await refusedStatus(relay.cdpUrl, EXT_ORIGIN)).toContain("403");
    expect(await refusedStatus(`ws://127.0.0.1:${relay.port}/json/version`)).toContain("404");
    expect((await fetch(`http://127.0.0.1:${relay.port}/json/version`)).status).toBe(404);
    expect(relay.cdpUrl).toMatch(/^ws:\/\/127\.0\.0\.1:\d+\/cdp\/[0-9a-f]{64}$/);
  });
  test("one CDP client at a time", async () => {
    const relay = await startRelay();
    await FakeExtension.connect(relay);
    await Cdp.connect(relay.cdpUrl);
    expect(await refusedStatus(relay.cdpUrl)).toContain("409");
  });
});

describe("several copies of the server (#314)", () => {
  /** GET /status with these headers, as node:http sends it (fetch cannot set Host). */
  function status(port: number, headers: Record<string, string> = {}, method = "GET", query = ""): Promise<{ code: number; body: string }> {
    return new Promise((resolve, reject) => {
      const req = request({ host: "127.0.0.1", port, path: `/status${query}`, method, headers }, (res) => {
        let body = "";
        res.on("data", (d) => (body += d));
        res.on("end", () => resolve({ code: res.statusCode ?? 0, body }));
      });
      req.on("error", reject);
      req.end();
    });
  }
  const refusedAsOtherCopy = (tabId: number, port: number) =>
    Object.assign(new Error(`tab ${tabId} is not shared with this copy of sap-ui-automation: another copy (port ${port}) uses it. One copy drives a tab at a time.`), { reason: "other_copy", copy: port });

  test("a tab another copy holds: not announced, not tried again, said with that copy's port; offered again, it is attached", async () => {
    const relay = await startRelay();
    const ext = await FakeExtension.connect(relay, [TAB5, TAB7]);
    let held = true;
    ext.onAttach = (req) => {
      if (req.tabId === 7 && held) throw refusedAsOtherCopy(7, 47823);
      return { tab: req.tabId === 5 ? TAB5 : TAB7 };
    };
    const cdp = await Cdp.connect(relay.cdpUrl);
    expect((await cdp.call("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true })).result).toEqual({});
    expect((await cdp.event("Target.attachedToTarget")).params.sessionId).toBe("tab-5");
    expect(relay.extensionInfo().elsewhere).toEqual({ tabs: 1, ports: [47823] });
    expect(elsewhereHint(relay.extensionInfo())).toBe(
      "1 SAP tab is held by another copy of sap-ui-automation (port 47823), such as another chat or agent panel: a tab belongs to one copy until that copy stops. sap_logon opens a tab of this chat's own.",
    );
    // Under sessions this copy lists, one line.
    expect(elsewhereHint(relay.extensionInfo(), true)).toBe("(1 more SAP tab is held by another copy of sap-ui-automation (port 47823).)");
    // With no session to act on (look, act, a test's connect): which copy may hold it, a chat's way to a tab of its own
    // (as sap_sessions says it: review of #357), and how each copy lets go (SAP-48 G6).
    const freeIt =
      "1 SAP tab is held by another copy of sap-ui-automation (port 47823): a tab belongs to one copy until that copy stops. In a chat, sap_logon opens a tab of the chat's own. Else that copy lets go: the CLI daemon with sap-ui-automation daemon stop, a paused test --debug run with sap-ui-automation test --step <id> stop, another chat or agent panel when it ends.";
    expect(heldElsewhere(relay.extensionInfo())).toBe(freeIt);
    // It is what the registry says after "No open SAP session found." in extension mode, and only there.
    expect(noSessionHint({ SAP_BROWSER: "extension" }, () => heldElsewhere(relay.extensionInfo()))).toBe(freeIt);
    expect(noSessionHint({ SAP_BROWSER: "attach" }, () => heldElsewhere(relay.extensionInfo()))).toBeUndefined();
    // Offered while the other copy still holds it: one try, no retry (a transient failure is tried again after 200 ms).
    ext.send({ type: "tabAdded", tab: TAB7 });
    await new Promise((r) => setTimeout(r, 400));
    expect(ext.of("attach").filter((r) => r.tabId === 7)).toHaveLength(2);
    expect(relay.extensionInfo().elsewhere?.tabs).toBe(1);
    // The other copy let go: the extension offers the tab again, and this copy takes it.
    held = false;
    ext.send({ type: "tabAdded", tab: TAB7 });
    expect((await cdp.event("Target.attachedToTarget")).params.sessionId).toBe("tab-7");
    expect(relay.extensionInfo().elsewhere).toBeUndefined();
    expect(elsewhereHint(relay.extensionInfo())).toBeUndefined();
  });

  test("GET /status says whether the extension is connected only to a copy with the pairing code, signed; never to a web page, another host name or another method", async () => {
    const relay = await startRelay();
    const host = { host: `127.0.0.1:${relay.port}` };
    const n = "abcdefghijklmnop";
    const asked = `?n=${n}&mac=${encodeURIComponent(hmac(CODE, "sap-gui-status-ask", n, ""))}`;
    const said = (extension: boolean, extensionVersion?: string) =>
      hmac(CODE, "sap-gui-status-say", n, `0.1.0|${extension}|${extensionVersion ?? ""}`);
    expect(JSON.parse((await status(relay.port, host, "GET", asked)).body)).toEqual({ server: "sap-ui-automation", version: "0.1.0", extension: false, mac: said(false) });
    const ext = await FakeExtension.connect(relay);
    expect(JSON.parse((await status(relay.port, { host: `localhost:${relay.port}` }, "GET", asked)).body)).toEqual({ server: "sap-ui-automation", version: "0.1.0", extension: true, extensionVersion: "0.1.0", mac: said(true, "0.1.0") });
    // Without the code (another user's copy on a shared host, any local program): only what the hello says.
    expect(JSON.parse((await status(relay.port, host)).body)).toEqual({ server: "sap-ui-automation", version: "0.1.0" });
    const other = `?n=${n}&mac=${encodeURIComponent(hmac("ZZZZZ-ZZZZZ-ZZZZZ-ZZZZZ-ZZZZZ-Z", "sap-gui-status-ask", n, ""))}`;
    expect(JSON.parse((await status(relay.port, host, "GET", other)).body)).toEqual({ server: "sap-ui-automation", version: "0.1.0" });
    expect((await status(relay.port, { ...host, origin: "https://evil.example" }, "GET", asked)).code).toBe(404);
    // A page that rebound its own name to 127.0.0.1 sends that name.
    expect((await status(relay.port, { host: `evil.example:${relay.port}` }, "GET", asked)).code).toBe(404);
    expect((await status(relay.port, host, "POST", asked)).code).toBe(404);
    ext.client.close();
  });

  test("a copy without the extension finds the copy that has it, and says what to do for an older and a newer extension", async () => {
    const holder = await startRelay();
    const here = await startRelay();
    await FakeExtension.connect(holder);
    // Another user's copy on a shared host: another code, its own extension connected; it says nothing to this one.
    const stranger = new ExtensionRelay({ code: "ZZZZZ-ZZZZZ-ZZZZZ-ZZZZZ-ZZZZZ-Z", port: 0 });
    await stranger.start();
    cleanup.push(() => stranger.close());
    await FakeExtension.connect(stranger, [], "ZZZZZ-ZZZZZ-ZZZZZ-ZZZZZ-ZZZZZ-Z");
    const nothing = await startRelay();
    const unused = nothing.port;
    await nothing.close();
    const found = await otherCopies(here.port, CODE, [holder.port, here.port, stranger.port, unused]);
    expect(found).toEqual([{ port: holder.port, version: "0.1.0", extension: true, extensionVersion: "0.1.0" }]);
    const older = elsewhereStep(found[0]!, here.port);
    expect(older.what).toBe(`the SAP UI MCP extension is connected to another copy of sap-ui-automation (port ${holder.port}), not to this one (port ${here.port})`);
    expect(older.why).toBe("The extension is 0.1.0; versions before 0.6.0 connect to one copy only, and an agent app may run several.");
    expect(older.todo).toBe(
      `update the extension to 0.6.0 or later (Chrome updates the store's copy by itself; an unpacked copy: \`npx -y sap-ui-automation@latest extension install\`, then reload it in chrome://extensions). Until then, Settings > Use a fixed port ${here.port} in its side panel moves it to this copy, away from the other; clear that field after the update.`,
    );
    // Doctor runs a copy of its own for a few seconds: it never names its own port as one to fix the extension to.
    const doctor = elsewhereStep(found[0]!, here.port, true);
    expect(doctor.what).toContain(`not to doctor's own (port ${here.port})`);
    expect(`${doctor.why} ${doctor.todo}`).not.toContain(`fixed port ${here.port}`);
    expect(doctor.todo).toContain("or close the agent app first, then run doctor again.");
    const newer = elsewhereStep({ ...found[0]!, extensionVersion: "0.6.0" }, here.port);
    expect(newer.todo).toContain("clear Settings > Use a fixed port");
    expect([versionAtLeast("0.6.0", "0.6.0"), versionAtLeast("0.10.1", "0.6.0"), versionAtLeast("1.0", "0.6.0"), versionAtLeast("0.5.3", "0.6.0"), versionAtLeast("", "0.6.0"), versionAtLeast(undefined, "0.6.0")]).toEqual([
      true,
      true,
      true,
      false,
      false,
      false,
    ]);
  });
});

describe("CDP emulation", () => {
  test("Browser.getVersion names the extension's Chrome", async () => {
    const relay = await startRelay();
    await FakeExtension.connect(relay);
    const cdp = await Cdp.connect(relay.cdpUrl);
    const r = await cdp.call("Browser.getVersion");
    expect(r.result).toEqual({ protocolVersion: "1.3", product: "Chrome/142.0.7444.59", revision: "", userAgent: UA, jsVersion: "" });
  });
  test("root auto-attach attaches every tab and announces it before answering", async () => {
    const relay = await startRelay();
    const ext = await FakeExtension.connect(relay, [TAB5, TAB7]);
    const cdp = await Cdp.connect(relay.cdpUrl);
    cdp.client.send({ id: 1, method: "Target.setAutoAttach", params: { autoAttach: true, waitForDebuggerOnStart: true, flatten: true } });
    const first = await cdp.client.next();
    const second = await cdp.client.next();
    const answer = await cdp.client.next();
    expect(first).toEqual({
      method: "Target.attachedToTarget",
      params: {
        sessionId: "tab-5",
        targetInfo: { targetId: "T5", type: "page", title: "SAP Easy Access", url: "https://sap.example/ui", attached: true, canAccessOpener: false, browserContextId: "sap-extension" },
        waitingForDebugger: false,
      },
    });
    expect(second.params.sessionId).toBe("tab-7");
    expect(second.params.targetInfo.openerId).toBe("T5");
    expect(answer).toEqual({ id: 1, result: {} });
    expect(ext.of("attach").map((r) => r.tabId)).toEqual([5, 7]);
  });
  test("browser-level questions are answered locally", async () => {
    const { cdp, ext } = await attachedSetup();
    expect((await cdp.call("Target.getBrowserContexts")).result).toEqual({ browserContextIds: [] });
    expect((await cdp.call("Target.setDiscoverTargets", { discover: true })).result).toEqual({});
    expect((await cdp.call("Target.getTargetInfo")).result.targetInfo.type).toBe("browser");
    expect((await cdp.call("Target.getTargetInfo", { targetId: "T7" })).result.targetInfo.url).toBe(TAB7.url);
    expect((await cdp.call("Target.getTargets")).result.targetInfos.map((t: Msg) => t.targetId)).toEqual(["T5", "T7"]);
    expect((await cdp.call("Browser.setDownloadBehavior", { behavior: "allowAndName", downloadPath: "/tmp/x", eventsEnabled: true })).result).toEqual({});
    expect((await cdp.call("Browser.getWindowForTarget")).error.message).toContain("not available through the extension");
    expect(ext.of("cdp")).toEqual([]);
  });
  test("a command on tab-5 goes to tab 5; the answer keeps id and sessionId", async () => {
    const { cdp, ext } = await attachedSetup();
    ext.onCdp = (req) => ({ echo: req.method, value: req.params?.expression });
    const r = await cdp.call("Runtime.evaluate", { expression: "1+1" }, "tab-5");
    expect(r).toEqual({ id: r.id, sessionId: "tab-5", result: { echo: "Runtime.evaluate", value: "1+1" } });
    const sent = ext.of("cdp")[0] as Msg;
    expect(sent).toMatchObject({ type: "cdp", tabId: 5, method: "Runtime.evaluate", params: { expression: "1+1" } });
    expect(sent.sessionId).toBeUndefined();
  });
  test("CDP errors from the tab come back as errors", async () => {
    const { cdp, ext } = await attachedSetup();
    ext.onCdp = () => {
      throw Object.assign(new Error("Cannot find context with specified id"), { code: -32602 });
    };
    const r = await cdp.call("Runtime.evaluate", { expression: "x", contextId: 99 }, "tab-7");
    expect(r.error).toEqual({ code: -32602, message: "Cannot find context with specified id" });
    expect(r.sessionId).toBe("tab-7");
  });
  test("a command the extension never answers fails after the timeout instead of hanging", async () => {
    const { cdp, ext } = await attachedSetup({ requestTimeoutMs: 200 });
    ext.onCdp = () => new Promise(() => {});
    const r = await cdp.call("Runtime.evaluate", { expression: "1" }, "tab-5");
    expect(r.error.message).toContain("did not answer");
  });
  // SAP-88: Playwright drops a context created before Page.getFrameTree's answer, so the page never gets a main world.
  test("a session's answer and the events the extension sent after it reach the client in the extension's order", async () => {
    const { cdp, ext } = await attachedSetup();
    ext.onCdp = () => new Promise(() => {}); // answered below, in one chunk with the events
    ext.client.listeners.push((m) => {
      if (m.type !== "cdp" || typeof m.id !== "number") return;
      const sid = m.sessionId ? { sessionId: m.sessionId } : {};
      const answer = m.method === "Page.fail" ? { id: m.id, error: { message: "no", code: -32000 } } : { id: m.id, result: { result: { frameTree: { frame: { id: "F5" } } } } };
      ext.client.sendTogether([
        answer,
        { type: "event", tabId: 5, ...sid, method: "Runtime.executionContextCreated", params: { context: { id: m.id } } },
        { type: "event", tabId: 5, ...sid, method: "Page.loadEventFired", params: { timestamp: m.id } },
      ]);
    });
    ext.send({ type: "event", tabId: 5, method: "Target.attachedToTarget", params: { sessionId: "CHILD1", targetInfo: { targetId: "F1", type: "iframe" }, waitingForDebugger: false } });
    await cdp.event("Target.attachedToTarget");
    const seen: Msg[] = [];
    cdp.client.listeners.push((m) => seen.push(m));
    const rounds: [string, string][] = [];
    for (let i = 0; i < 10; i++) rounds.push(["Page.getFrameTree", "tab-5"], ["Page.getFrameTree", "CHILD1"], ["Page.fail", "tab-5"]);
    for (const [method, session] of rounds) {
      seen.length = 0;
      const r = await cdp.call(method, {}, session);
      await cdp.event("Page.loadEventFired");
      cdp.client.drop(() => true);
      expect(r.sessionId).toBe(session);
      expect(seen.map((m) => m.method ?? (m.error ? "error" : "result"))).toEqual([method === "Page.fail" ? "error" : "result", "Runtime.executionContextCreated", "Page.loadEventFired"]);
    }
  });
  test("a tab's events the extension sent right after its attach answer come out after the tab's announcement, not dropped", async () => {
    const { cdp, ext } = await attachedSetup();
    const TAB9: ExtensionTab = { tabId: 9, targetId: "T9", url: "https://sap.example/ui9", title: "VA03" };
    ext.onAttach = () => new Promise(() => {}); // answered below, in one chunk with the event
    ext.client.listeners.push((m) => {
      if (m.type === "attach" && m.tabId === 9) ext.client.sendTogether([{ id: m.id, result: { tab: TAB9 } }, { type: "event", tabId: 9, method: "Page.loadEventFired", params: { timestamp: 9 } }]);
    });
    const seen: Msg[] = [];
    cdp.client.listeners.push((m) => seen.push(m));
    ext.send({ type: "tabAdded", tab: TAB9 });
    expect((await cdp.event("Page.loadEventFired")).sessionId).toBe("tab-9");
    expect(seen.map((m) => m.method)).toEqual(["Target.attachedToTarget", "Page.loadEventFired"]);
  });
  test("a tab's events come out under its session; child sessions are learned and routed", async () => {
    const { cdp, ext } = await attachedSetup();
    ext.send({ type: "event", tabId: 5, method: "Page.loadEventFired", params: { timestamp: 1 } });
    expect(await cdp.event("Page.loadEventFired")).toEqual({ method: "Page.loadEventFired", params: { timestamp: 1 }, sessionId: "tab-5" });
    ext.send({ type: "event", tabId: 5, method: "Target.attachedToTarget", params: { sessionId: "CHILD1", targetInfo: { targetId: "F1", type: "iframe" }, waitingForDebugger: true } });
    expect((await cdp.event("Target.attachedToTarget")).sessionId).toBe("tab-5");
    ext.onCdp = () => ({ ok: true });
    const r = await cdp.call("Runtime.runIfWaitingForDebugger", {}, "CHILD1");
    expect(r).toMatchObject({ sessionId: "CHILD1", result: { ok: true } });
    expect(ext.of("cdp").at(-1)).toMatchObject({ tabId: 5, sessionId: "CHILD1", method: "Runtime.runIfWaitingForDebugger" });
    ext.send({ type: "event", tabId: 5, sessionId: "CHILD1", method: "Runtime.executionContextCreated", params: { context: { id: 3 } } });
    expect((await cdp.event("Runtime.executionContextCreated")).sessionId).toBe("CHILD1");
    ext.send({ type: "event", tabId: 5, method: "Target.detachedFromTarget", params: { sessionId: "CHILD1" } });
    await cdp.event("Target.detachedFromTarget");
    expect((await cdp.call("Runtime.enable", {}, "CHILD1")).error.message).toContain("No session");
  });
  test("newCDPSession: a browser session, an alias on the tab, and its detach", async () => {
    const { cdp, ext } = await attachedSetup();
    const browserSession = (await cdp.call("Target.attachToBrowserTarget")).result.sessionId;
    expect(browserSession).toMatch(/^browser-\d+$/);
    expect((await cdp.call("Browser.getVersion", {}, browserSession)).result.product).toBe("Chrome/142.0.7444.59");
    const alias = (await cdp.call("Target.attachToTarget", { targetId: "T5", flatten: true }, browserSession)).result.sessionId;
    expect(alias).toMatch(/^tab-5-\d+$/);
    ext.onCdp = () => ({ targetInfo: { targetId: "T5" } });
    expect((await cdp.call("Target.getTargetInfo", {}, alias)).result).toEqual({ targetInfo: { targetId: "T5" } });
    expect(ext.of("cdp").at(-1)).toMatchObject({ tabId: 5, method: "Target.getTargetInfo" });
    expect(ext.of("cdp").at(-1)?.sessionId).toBeUndefined();
    expect((await cdp.call("Target.detachFromTarget", { sessionId: alias }, browserSession)).result).toEqual({});
    expect(await cdp.event("Target.detachedFromTarget")).toEqual({ method: "Target.detachedFromTarget", params: { sessionId: alias, targetId: "T5" }, sessionId: browserSession });
    expect((await cdp.call("Runtime.enable", {}, alias)).error.message).toContain("No session");
    expect(ext.of("detach")).toEqual([]);
  });
  test("tabAdded attaches and announces; tabRemoved and detached end the session", async () => {
    const { cdp, ext } = await attachedSetup();
    const tab9: ExtensionTab = { tabId: 9, targetId: "T9", url: "https://sap.example/new", title: "New" };
    ext.tabs.push(tab9);
    ext.send({ type: "tabAdded", tab: tab9 });
    const added = await cdp.event("Target.attachedToTarget");
    expect(added.params).toMatchObject({ sessionId: "tab-9", targetInfo: { targetId: "T9", url: tab9.url } });
    ext.send({ type: "tabRemoved", tabId: 9, reason: "left_origin" });
    expect((await cdp.event("Target.detachedFromTarget")).params).toEqual({ sessionId: "tab-9", targetId: "T9" });
    ext.send({ type: "detached", tabId: 7, reason: "target_closed" });
    expect((await cdp.event("Target.detachedFromTarget")).params).toEqual({ sessionId: "tab-7", targetId: "T7" });
    expect((await cdp.call("Page.enable", {}, "tab-7")).error.message).toContain("No session");
  });
  test("tabAdded retries once after a transient attach failure, and tabRemoved during attach does not re-add it", async () => {
    const { cdp, ext } = await attachedSetup();
    const tab9: ExtensionTab = { tabId: 9, targetId: "T9", url: "https://sap.example/retry", title: "Retry" };
    let attempts = 0;
    ext.onAttach = (req) => {
      if (req.tabId === 9 && ++attempts === 1) throw new Error("cannot attach to tab 9: target busy");
      return { tab: tab9 };
    };
    ext.send({ type: "tabAdded", tab: tab9 });
    const added = await cdp.event("Target.attachedToTarget");
    expect(added.params).toMatchObject({ sessionId: "tab-9", targetInfo: { targetId: "T9", url: tab9.url } });
    expect(attempts).toBe(2);

    // A tabRemoved arriving while attach is in flight detaches and never announces the removed tab.
    const tab10: ExtensionTab = { tabId: 10, targetId: "T10", url: "https://sap.example/gone", title: "Gone" };
    let release!: () => void;
    ext.onAttach = async () => {
      await new Promise<void>((r) => (release = r));
      return { tab: tab10 };
    };
    ext.send({ type: "tabAdded", tab: tab10 });
    while (!release) await new Promise((r) => setTimeout(r, 5));
    ext.send({ type: "tabRemoved", tabId: 10, reason: "closed" });
    await new Promise((r) => setTimeout(r, 20));
    release();
    const deadline = Date.now() + 2000;
    while (!ext.of("detach").some((r) => r.tabId === 10) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));
    expect(ext.of("detach").some((r) => r.tabId === 10)).toBe(true);
    expect((await cdp.call("Page.enable", {}, "tab-10")).error.message).toContain("No session");
  });
  test("tabs, windows and contexts are never created or closed", async () => {
    const { cdp } = await attachedSetup();
    for (const method of ["Target.createTarget", "Target.closeTarget", "Target.createBrowserContext", "Browser.close"])
      expect((await cdp.call(method, { url: "about:blank", targetId: "T5" })).error.message).toContain("never opens or closes");
  });
  test("the extension leaving closes the CDP client", async () => {
    const { cdp, ext, relay } = await attachedSetup();
    ext.client.close();
    expect((await cdp.client.closed).code).toBe(1011);
    expect(relay.extensionInfo().connected).toBe(false);
  });
  test("the CDP client leaving detaches every tab", async () => {
    const { cdp, ext, relay } = await attachedSetup();
    cdp.client.close();
    await cdp.client.closed;
    const deadline = Date.now() + 2000;
    while (ext.of("detach").length < 2 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));
    expect(ext.of("detach").map((r) => r.tabId).sort()).toEqual([5, 7]);
    expect(relay.extensionInfo().cdpClient).toBe(false);
    // A new client can come.
    const again = await Cdp.connect(relay.cdpUrl);
    expect((await again.call("Browser.getVersion")).result.product).toContain("Chrome/");
  });
  test("a CDP client without an extension is closed", async () => {
    const relay = await startRelay();
    const c = await Client.connect(relay.cdpUrl);
    expect((await c.closed).code).toBe(1011);
  });
});

/**
 * Playwright end to end through the relay. The fake extension stands on a real
 * Chromium as chrome.debugger would: one flat CDP session on the page, child
 * sessions passed through. Runs when SAP_TEST_CHROME names a Chromium binary.
 */
describe.skipIf(!process.env.SAP_TEST_CHROME)("Playwright through the relay", () => {
  test("connectOverCDP gets the page; evaluate, title, click, newCDPSession and keys work", async () => {
    const html = `<!doctype html><title>Relay test</title><button id="b" onclick="this.textContent='clicked'">press</button><input id="i" onkeydown="if(event.key==='Enter')this.value='entered'">`;
    const site = createServer((_req, res) => res.writeHead(200, { "content-type": "text/html" }).end(html)).listen(0, "127.0.0.1");
    await new Promise((r) => site.once("listening", r));
    cleanup.push(() => new Promise<void>((r) => site.close(() => r())));
    const url = `http://127.0.0.1:${(site.address() as { port: number }).port}/`;

    const dataDir = await mkdtemp(join(tmpdir(), "sap-gui-relay-chrome-"));
    cleanup.push(() => rm(dataDir, { recursive: true, force: true }));
    const backing = await chromium.launchPersistentContext(dataDir, { executablePath: process.env.SAP_TEST_CHROME ?? "", headless: true, args: ["--remote-debugging-port=0"] });
    cleanup.push(() => backing.close());
    const realPage = backing.pages()[0] ?? (await backing.newPage());
    await realPage.goto(url);
    const real = await realTab(dataDir, url, "Relay test", cleanup);
    const relay = await startRelay();
    const ext = await FakeExtension.connect(relay, [real.tab]);
    real.serve(ext);
    const target = { targetId: real.tab.targetId };

    const browser = await chromium.connectOverCDP(relay.cdpUrl, { noDefaults: true, isLocal: true, timeout: 20_000 });
    try {
      expect(browser.version()).toMatch(/^\d+\./);
      const pages = browser.contexts().flatMap((c) => c.pages());
      expect(pages.map((p) => p.url())).toEqual([url]);
      const page = pages[0]!;
      expect(await page.title()).toBe("Relay test");
      expect(await page.evaluate(() => 6 * 7)).toBe(42);
      await page.click("#b");
      expect(await page.textContent("#b")).toBe("clicked");
      const session = await page.context().newCDPSession(page);
      const { targetInfo } = await session.send("Target.getTargetInfo");
      expect(targetInfo.targetId).toBe(target.targetId);
      await session.send("Emulation.setFocusEmulationEnabled", { enabled: true });
      await session.detach();
      await page.focus("#i");
      await page.keyboard.press("Enter");
      expect(await page.inputValue("#i")).toBe("entered");
      expect(await realPage.inputValue("#i")).toBe("entered");
    } finally {
      await browser.close();
    }
    const deadline = Date.now() + 3000;
    while (!ext.of("detach").length && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
    expect(ext.of("detach").map((r) => r.tabId)).toEqual([1]);
  }, 60_000);
});
