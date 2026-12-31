/**
 * The extension's service worker (extension/background.js and extension/worker/), a function at a time, with stand-ins
 * for chrome.*: how it boots after a restart, how often it asks a relay that said no, the tabs it holds
 * back, and how a logon watches its tab.
 * The *-chrome.test.ts files of this folder run the whole worker in Chromium.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { EXTENSION, workerFiles, workerSource } from "../../../helpers/extension-worker.js";

const bg = workerSource();

/** The source of a top-level function of the worker. */
function source(name: string): string {
  const start = bg.search(new RegExp(`^(async )?function ${name}\\(`, "m"));
  expect(start).toBeGreaterThanOrEqual(0);
  return bg.slice(start, bg.indexOf("\n}\n", start) + 2);
}
/** The top-level `const` lines of the worker with these names (those that exist). */
const consts = (...names: string[]) => names.map((n) => bg.match(new RegExp(`^const ${n} = .*$`, "m"))?.[0] ?? "").join("\n");
const flush = () => new Promise((r) => setTimeout(r, 0));

describe("the worker's files", () => {
  const read = (f: string) => readFileSync(join(EXTENSION, f), "utf8");
  /** The files a file imports, as paths in the extension's folder. */
  const importsOf = (f: string) => [...read(f).matchAll(/^import (?:[^;]*? from )?"([^"]+)";/gm)].map((m) => posix.join(posix.dirname(f), m[1]!));

  test("background.js imports every one of them, statically, and none imports back a file that imports it", () => {
    const done = new Set<string>();
    const visit = (f: string, path: string[]): void => {
      expect(path).not.toContain(f);
      if (done.has(f)) return;
      for (const g of importsOf(f)) visit(g, [...path, f]);
      done.add(f);
    };
    visit("background.js", []);
    expect([...done].filter((f) => f.startsWith("worker/")).sort()).toEqual(workerFiles().filter((f) => f !== "background.js"));
    expect(done).not.toContain("panel.js");
  });

  test("every listener is registered while the files load: a worker that Chrome wakes misses no event", () => {
    // import() does not work in a service worker, and a top-level await would let events pass before the listeners.
    expect(bg.replace(/^\s*\/\/.*$/gm, "")).not.toMatch(/\bimport\(|^await\b|^(?:const|let) [^\n]*= await\b/m);
    const listeners = bg.match(/^.*\bchrome\.\w+\.on\w+\.addListener\(/gm)!;
    expect(listeners.filter((l) => !l.startsWith("chrome."))).toEqual([]);
    expect(listeners.map((l) => l.slice("chrome.".length, l.indexOf(".addListener"))).sort()).toEqual([
      "alarms.onAlarm",
      "debugger.onDetach",
      "debugger.onEvent",
      "permissions.onAdded",
      "permissions.onRemoved",
      "runtime.onInstalled",
      "runtime.onMessage",
      "runtime.onStartup",
      "storage.onChanged",
      "tabs.onCreated",
      "tabs.onRemoved",
      "tabs.onReplaced",
      "tabs.onUpdated",
      "tabs.onUpdated",
    ]);
  });
});

describe("worker restart", () => {
  test("held tabs are held at once, and watched only after the earlier worker's attachments are released", async () => {
    const privateTabs = new Set<number>();
    const guarded: number[] = [];
    const chrome = { storage: { session: { get: async () => ({ privateTabs: [7, "x", 9] }) } } };
    const restorePrivate = new Function("chrome", "privateTabs", "guardTab", `${source("restorePrivate")}\nreturn restorePrivate;`)(chrome, privateTabs, (id: number) => guarded.push(id)) as (
      released: Promise<unknown>,
    ) => Promise<void>;
    let release!: () => void;
    const done = restorePrivate(new Promise<void>((r) => (release = r)));
    await flush();
    // Released after the guard attached, the release would detach the guard's own session.
    expect([...privateTabs]).toEqual([7, 9]);
    expect(guarded).toEqual([]);
    release();
    await done;
    expect(guarded).toEqual([7, 9]);
  });

  test("the boot hands the release to restorePrivate and does not release twice", () => {
    const boot = bg.slice(bg.indexOf("const leftoversReleased = "));
    expect(boot).toMatch(/const leftoversReleased = releaseLeftovers\(\)/);
    expect(boot).toMatch(/restorePrivate\(leftoversReleased\)/);
    expect(boot.match(/releaseLeftovers\(\)/g)).toHaveLength(1);
  });
});

describe("looking for the server", () => {
  /** ensureConnected and scheduleRetry, with a scan that ends in `reason` ("connected": a copy answered); returns the delay to the next look. */
  async function retryAfter(reason: string): Promise<number> {
    const delays: number[] = [];
    const run = new Function(
      "scanResult",
      "setTimeout",
      `${consts("MAX_BACKOFF_MS", "MAX_REFUSED_BACKOFF_MS", "REFUSALS", "DISCOVER_MS", "DISCOVER_MAX_MS")}
       const conns = new Map();
       let connecting = null, dropping = null, failures = 0, retryTimer = null, nextScanAt = 0, discoverMs = DISCOVER_MS;
       const status = { state: "starting" };
       async function scan() { status.state = scanResult; if (scanResult === "connected") conns.set(1, {}); return conns.size > 0; }
       ${sources("scheduleRetry", "later", "ensureConnected")}
       return ensureConnected({ force: true });`,
    );
    await run(reason, (_f: unknown, ms: number) => (delays.push(ms), 0));
    return delays.at(-1)!;
  }

  test("a wrong pairing code or a busy relay waits 30 s before the next try", async () => {
    expect(await retryAfter("wrong_code")).toBe(30000);
    expect(await retryAfter("busy")).toBe(30000);
  });

  test("no server yet: the next try is within 3 s", async () => {
    expect(await retryAfter("not_found")).toBeLessThanOrEqual(3000);
  });

  test("connected to a copy: the other ports are looked at again after 10 s, then less often while nothing comes, up to 30 s (#314)", async () => {
    expect(await retryAfter("connected")).toBe(10000);
    const delays: number[] = [];
    const run = new Function(
      "setTimeout",
      `${consts("MAX_BACKOFF_MS", "MAX_REFUSED_BACKOFF_MS", "REFUSALS", "DISCOVER_MS", "DISCOVER_MAX_MS")}
       const conns = new Map([[1, {}]]);
       let connecting = null, dropping = null, failures = 0, retryTimer = null, nextScanAt = 0, discoverMs = DISCOVER_MS;
       const status = { state: "connected" };
       async function scan() { return true; }
       ${sources("scheduleRetry", "later", "ensureConnected")}
       return async () => { for (let i = 0; i < 5; i++) await ensureConnected({ force: true }); };`,
    )((_f: unknown, ms: number) => (delays.push(ms), 0)) as () => Promise<void>;
    await run();
    expect(delays).toEqual([10000, 15000, 22500, 30000, 30000]);
  });

  test("a relay that refused is not asked again before its wait, not even when the panel opens; another code waits 5 min while a copy is connected (#314 review)", async () => {
    const tried: number[] = [];
    const run = new Function(
      "tried",
      `const PORT_FIRST = 1, PORT_LAST = 3;
       ${consts("MAX_REFUSED_BACKOFF_MS", "OTHER_CODE_MS", "REFUSALS", "STATUS_RANK")}
       const conns = new Map([[1, { port: 1 }]]);
       let status = {};
       const now = Date.now();
       const refusedAt = new Map([[2, { at: now - 60000, reason: "wrong_code" }], [3, { at: now - 60000, reason: "busy" }]]);
       async function getConfig() { return { code: "X", codeManaged: false }; }
       async function pairWithHelper() { return { ok: false }; }
       function setStatus(s) { status = s; }
       async function tryPort(port) { tried.push(port); return { ok: false, reason: "not_found" }; }
       async function adopt() { return false; }
       ${source("scan")}
       return scan;`,
    )(tried) as () => Promise<boolean>;
    expect(await run()).toBe(true);
    // Port 2 refused this code a minute ago: not before 5 min while port 1 is connected. Port 3 was busy: after 30 s.
    expect(tried).toEqual([3]);
    expect(source("ensureConnected")).toContain("connecting = scan()");
  });

  test("every port is tried at once, and every copy that answers is kept; none is tried before another (#314)", () => {
    const scan = source("scan");
    expect(scan).toContain("await Promise.all(ports.map(async (port) => ({ port, r: await tryPort(port, cfg.code) })))");
    expect(scan).toContain("!conns.has(p)");
    expect(bg).not.toMatch(/lastPort/);
  });
});

describe("leftovers", () => {
  test("no write-only state, unused list or ignored argument; the side panel is not called a popup", () => {
    expect(bg).not.toMatch(/\bwsPort\b/);
    expect(bg).not.toMatch(/^const KINDS = /m);
    expect(bg).not.toMatch(/noteAgentTab\([^)]*,/);
    expect(bg).not.toMatch(/popup/i);
  });
});

/** These top-level functions of the worker, those that exist (a fix may split one in two). */
const sources = (...names: string[]) => names.filter((n) => new RegExp(`^(async )?function ${n}\\(`, "m").test(bg)).map(source).join("\n");

describe("reconnecting", () => {
  test("a reconnect ends what waited on the old server: its requests fail at once, its recording badge goes", async () => {
    const calls: string[] = [];
    const run = new Function(
      "calls",
      `const WebSocket = { CLOSED: 3 };
       const closeListeners = [];
       let sock = { readyState: 1, addEventListener(_e, f) { closeListeners.push(f); }, close() { calls.push("close"); sock.readyState = 3; sock.onclose && sock.onclose(); for (const f of closeListeners) f(); } };
       const conn = { port: 1, ws: sock, chan: {}, requests: ["record"], told: new Map([[4, {}]]) };
       const conns = new Map([[1, conn]]);
       let pingTimer = 1, connecting = null, dropping = null, failures = 3, nextScanAt = 99;
       const refusedAt = new Map([[2, { at: 1, reason: "busy" }]]);
       ${consts("CLOSE_WAIT_MS")}
       const serverPending = new Map();
       let recording = { state: "on" }, recordingConn = conn;
       function setRecording(r) { recording = r; recordingConn = null; }
       // tab 4 is the copy's, tab 6 reserved for it
       const owners = new Map([[4, conn]]), reserved = new Map([[6, { conn, until: Infinity }]]), attaching = new Map();
       async function detachTab(id, release) { calls.push("detach " + id + (release ? " (let go)" : "")); owners.delete(id); }
       function reoffer(id) { calls.push("offered " + id); }
       function holderOf(id) { return owners.get(id) || null; }
       function clearInterval() {}
       function setStatus() {}
       function scheduleRetry() { calls.push("retry"); }
       const status = { port: 1 };
       async function ensureConnected(o) { calls.push("ensure:" + o.force); return true; }
       ${sources("dropConnection", "teardown", "reconnect", "dropForReconnect", "socketClosed")}
       // the socket's close event, as adopt() sets it
       sock.onclose = () => teardown(conn, "disconnected", false);
       let error = null;
       serverPending.set(1, { conn, resolve() {}, reject(e) { error = e.message; } });
       return reconnect().then(() => ({ error, pending: serverPending.size, recording, pingTimer, conns: conns.size, owners: owners.size, reserved: reserved.size, refused: refusedAt.size }));`,
    );
    const r = await run(calls);
    expect(r).toEqual({ error: "The agent disconnected.", pending: 0, recording: null, pingTimer: null, conns: 0, owners: 0, reserved: 0, refused: 0 });
    // the tab it reserved and the tab it held are offered to the other copies; the held one is let go first
    expect(calls.slice(0, 3)).toEqual(["offered 6", "detach 4 (let go)", "offered 4"]);
    // the old socket's close is not taken for a lost server: no second backoff on top of the reconnect
    expect(calls).not.toContain("retry");
    expect(calls).toContain("close");
    expect(calls.at(-1)).toBe("ensure:true");
  });

  /**
   * reconnect and ensureConnected with a socket whose close event comes when the test says (the relay
   * answering the close). The relay refuses a new extension as busy until it saw the old socket close (SAP-114).
   */
  function reconnectLab() {
    const calls: string[] = [];
    const lab = new Function(
      "calls",
      `const WebSocket = { CLOSED: 3 };
       const closeListeners = [];
       const timers = [];
       const sock = { readyState: 1, addEventListener(_e, f) { closeListeners.push(f); }, close() { calls.push("close sent"); sock.readyState = 2; } };
       const conns = new Map([[1, { port: 1, ws: sock, chan: {}, requests: [], told: new Map() }]]);
       let pingTimer = null, connecting = null, dropping = null, failures = 0, retryTimer = null, nextScanAt = 0, recordingConn = null, discoverMs = 10000;
       const serverPending = new Map(), owners = new Map(), reserved = new Map(), attaching = new Map(), refusedAt = new Map();
       const status = { state: "connected", port: 1 };
       ${consts("MAX_BACKOFF_MS", "MAX_REFUSED_BACKOFF_MS", "REFUSALS", "CLOSE_WAIT_MS", "DISCOVER_MS", "DISCOVER_MAX_MS")}
       function setRecording() {}
       function clearInterval() {}
       function clearTimeout() {}
       function setTimeout(f, ms) { timers.push({ f, ms }); return timers.length; }
       function setStatus() {}
       // The relay refuses as busy while the old socket is not closed.
       async function scan() {
         const busy = sock.readyState !== 3;
         calls.push(busy ? "scan: busy" : "scan: connected");
         if (busy) { status.state = "busy"; return false; }
         conns.set(1, {}); status.state = "connected"; return true;
       }
       ${sources("dropConnection", "scheduleRetry", "later", "ensureConnected", "reconnect", "dropForReconnect", "socketClosed")}
       return {
         reconnect, ensureConnected, timers,
         closed() { calls.push("closed"); sock.readyState = 3; for (const f of closeListeners) f(); },
       };`,
    );
    return { calls, ...(lab(calls) as { reconnect(): Promise<boolean>; ensureConnected(o?: { force?: boolean }): Promise<boolean>; timers: { f(): void; ms: number }[]; closed(): void }) };
  }

  test("a reconnect looks for the server only once the old socket closed: the relay would refuse it as busy (SAP-114)", async () => {
    const lab = reconnectLab();
    const done = lab.reconnect();
    await flush();
    expect(lab.calls).toEqual(["close sent"]);
    lab.closed();
    expect(await done).toBe(true);
    expect(lab.calls).toEqual(["close sent", "closed", "scan: connected"]);
  });

  test("a look for the server while a reconnect drops the old socket (a tab event, the alarm) waits for that reconnect (SAP-114)", async () => {
    const lab = reconnectLab();
    const done = lab.reconnect();
    const meanwhile = lab.ensureConnected();
    const forced = lab.ensureConnected({ force: true });
    await flush();
    expect(lab.calls).toEqual(["close sent"]);
    lab.closed();
    expect(await Promise.all([done, meanwhile, forced])).toEqual([true, true, true]);
    expect(lab.calls).toEqual(["close sent", "closed", "scan: connected"]);
  });

  test("a relay that never answers the close: the reconnect looks again after CLOSE_WAIT_MS", async () => {
    const lab = reconnectLab();
    const done = lab.reconnect();
    await flush();
    const wait = lab.timers.find((t) => t.ms === 3000);
    expect(wait).toBeDefined();
    wait?.f();
    expect(await done).toBe(false);
    expect(lab.calls).toEqual(["close sent", "scan: busy"]);
  });
});

describe("registered systems", () => {
  /** handlePanel with stand-ins: the systems kept, Chrome's granted sites and what was removed. */
  function panel(systems: Record<string, unknown>[], managed: string[] = []) {
    const granted = new Set(systems.map((s) => `${new URL(String(s.url)).protocol}//${new URL(String(s.url)).hostname}/*`));
    const removed: string[] = [];
    const chrome = {
      permissions: {
        contains: async ({ origins }: { origins: string[] }) => origins.every((o) => granted.has(o)),
        remove: async ({ origins }: { origins: string[] }) => {
          for (const o of origins) (removed.push(o), granted.delete(o));
          return true;
        },
      },
    };
    const state = { systems: structuredClone(systems) };
    const handlePanel = new Function(
      "chrome",
      "state",
      "scope",
      `async function getSystems() { return structuredClone(state.systems); }
       async function putSystems(l) { state.systems = l; }
       function newId() { return "new"; }
       async function forgetPassword() {}
       async function savePassword() { return "profile"; }
       function scheduleRecompute() {}
       ${sources("systemPattern", "kindOf", "cleanSystemInput", "releaseSite", "handlePanel")}
       return handlePanel;`,
    )(chrome, state, { managed }) as (m: unknown) => Promise<unknown>;
    return { handlePanel, granted, removed, state };
  }

  test("a system moved to another host no longer shares the old one", async () => {
    const p = panel([{ id: "a", name: "ECC", url: "https://old.example.com/sap/bc/gui/sap/its/webgui", passwordIn: null }]);
    p.granted.add("https://new.example.com/*");
    await p.handlePanel({ cmd: "saveSystem", system: { id: "a", name: "ECC", url: "https://new.example.com/sap/bc/gui/sap/its/webgui" } });
    expect(p.removed).toEqual(["https://old.example.com/*"]);
    expect(p.state.systems.map((s) => s.url)).toEqual(["https://new.example.com/sap/bc/gui/sap/its/webgui"]);
  });

  test("the old host stays shared while another system is on it, or IT's policy shares it; a same-host edit removes nothing", async () => {
    const two = panel([
      { id: "a", name: "ECC", url: "https://old.example.com/a", passwordIn: null },
      { id: "b", name: "S4", url: "https://old.example.com/b", passwordIn: null },
    ]);
    two.granted.add("https://new.example.com/*");
    await two.handlePanel({ cmd: "saveSystem", system: { id: "a", name: "ECC", url: "https://new.example.com/a" } });
    expect(two.removed).toEqual([]);

    const managed = panel([{ id: "a", name: "ECC", url: "https://old.example.com/a", passwordIn: null }], ["https://old.example.com/*"]);
    managed.granted.add("https://new.example.com/*");
    await managed.handlePanel({ cmd: "saveSystem", system: { id: "a", name: "ECC", url: "https://new.example.com/a" } });
    expect(managed.removed).toEqual([]);

    const same = panel([{ id: "a", name: "ECC", url: "https://old.example.com/a", passwordIn: null }]);
    await same.handlePanel({ cmd: "saveSystem", system: { id: "a", name: "ECC", url: "https://old.example.com:8443/b" } });
    expect(same.removed).toEqual([]);

    // deleting still releases the site
    await same.handlePanel({ cmd: "deleteSystem", id: "a" });
    expect(same.removed).toEqual(["https://old.example.com/*"]);
  });
});

describe("tabs held back while a password field shows", () => {
  /** guardTab with stand-ins: the tab shows SAP's logon page for `rounds` checks, then is closed. */
  async function guard(paused: { now: boolean }, rounds = 4, o: { failAttaches?: number; kinds?: (string | { kind: string; host: string })[]; systems?: { url: string; kind?: string }[] } = {}) {
    const attaches: number[] = [];
    // every debugger call in order: "attach", "attach-failed", the CDP method, "detach"
    const log: string[] = [];
    let checks = 0;
    let fails = o.failAttaches ?? 0;
    let session = false;
    const kinds = [...(o.kinds ?? [])];
    const chrome = {
      tabs: { get: async (id: number) => (checks++ < rounds ? { id, url: "https://sap.example.com/" } : null) },
      debugger: {
        attach: async ({ tabId }: { tabId: number }) => {
          if (fails-- > 0 || session) {
            log.push("attach-failed");
            throw new Error("Cannot attach");
          }
          attaches.push(tabId);
          log.push("attach");
          session = true;
        },
        sendCommand: async (_t: unknown, m: string) => {
          log.push(session ? m : `${m}-failed`);
          if (!session) throw new Error("Not attached");
          return {};
        },
        detach: async () => {
          log.push("detach");
          session = false;
        },
      },
    };
    const probe = async () => {
      if (!session) return { kind: "loading", unreadable: true };
      const k = kinds.shift() ?? "logon";
      return typeof k === "string" ? { kind: k } : k;
    };
    const systems = o.systems ?? [];
    const privateTabs = new Set<number>();
    const guardTab = new Function(
      "chrome",
      "privateTabs",
      "paused",
      "probe",
      "systems",
      `${consts("PASSWORD_KINDS", "PASSWORD_WATCH_MS")}
       const guards = new Set(), logonTabs = new Set(), attached = new Map();
       async function getSystems() { return systems; }
       ${sources("kindOf", "otherSystemAt")}
       async function sleep() {}
       async function getConfig() { return { paused: paused.now }; }
       async function scheduleRecompute() {}
       async function detachTab() {}
       async function evalIn() {}
       const CLEAR_PASSWORDS = "";
       async function tabUrl(_id, t) { return t && t.url; }
       function persistPrivate() {}
       function invalidateTargets() {}
       ${source("guardTab")}
       return guardTab;`,
    )(chrome, privateTabs, paused, probe, systems) as (tabId: number, o?: Record<string, boolean>) => Promise<void>;
    return { attaches, log, privateTabs, attachedOwn: () => void (session = true), run: (o?: Record<string, boolean>) => guardTab(5, o) };
  }

  test("Cancel on Chrome's debugging bar (sharing paused): the extension does not attach again, the tab stays held", async () => {
    const g = await guard({ now: true });
    let held = false;
    const done = g.run({ attachedOwn: true });
    held = g.privateTabs.has(5);
    await done;
    expect(held).toBe(true);
    expect(g.attaches).toEqual([]);
    const fresh = await guard({ now: true });
    await fresh.run();
    expect(fresh.attaches).toEqual([]);
  });

  test("the first attach fails (Chrome opened the tab): the later attach sets the service-worker bypass", async () => {
    const g = await guard({ now: false }, 4, { failAttaches: 1 });
    await g.run();
    const at = g.log.indexOf("attach");
    expect(at).toBeGreaterThan(0);
    expect(g.log.slice(at, at + 3)).toEqual(["attach", "Network.enable", "Network.setBypassServiceWorker"]);
  });

  test("guarded while paused, then shared again: the attach after Resume sets the service-worker bypass", async () => {
    let reads = 0;
    const g = await guard({ get now() { return reads++ < 3; } }, 6); // paused for the first rounds
    await g.run();
    expect(g.attaches).toEqual([5]);
    const at = g.log.indexOf("attach");
    expect(g.log.slice(at, at + 3)).toEqual(["attach", "Network.enable", "Network.setBypassServiceWorker"]);
  });

  test("paused, the guard's own session (a refused logon): the tab is released once the field is gone", async () => {
    const g = await guard({ now: true }, 10, { kinds: ["logon", "app"] });
    g.attachedOwn();
    await g.run({ attachedOwn: true });
    expect(g.attaches).toEqual([]);
    expect(g.log.filter((x) => x === "detach")).toEqual(["detach"]);
    expect(g.privateTabs.has(5)).toBe(false);
  });

  test("sharing on: the held tab is watched, attached again after a detach", async () => {
    const g = await guard({ now: false }, 3);
    await g.run({ attachedOwn: true });
    expect(g.attaches.length).toBeGreaterThan(0);
  });

  test("a plain page is held as long as a late form may come; a page of an \"other\" system is that system logged on: released at once", async () => {
    // A page that is neither the system nor a password page: still held when the tab closes (no release).
    const plain = await guard({ now: false }, 5, { kinds: ["logon", ...Array(10).fill({ kind: "page", host: "elsewhere.example.com" })] });
    await plain.run({ attachedOwn: true });
    expect(plain.log).not.toContain("detach");
    // The same page at the host of a registered "other" system: released after one probe.
    const other = await guard({ now: false }, 5, { kinds: ["logon", { kind: "page", host: "crm.example.com" }], systems: [{ url: "https://crm.example.com/start" }] });
    await other.run({ attachedOwn: true });
    expect(other.log.filter((x) => x === "detach")).toEqual(["detach"]);
    expect(other.privateTabs.has(5)).toBe(false);
    // A Web GUI system's host: a plain page there is not the system, still held.
    const webgui = await guard({ now: false }, 5, { kinds: ["logon", ...Array(10).fill({ kind: "page", host: "ecc.example.com" })], systems: [{ url: "https://ecc.example.com/sap/bc/gui/sap/its/webgui" }] });
    await webgui.run({ attachedOwn: true });
    expect(webgui.log).not.toContain("detach");
  });

  test("Cancel on the bar while only a held tab is watched pauses sharing, as for a shared tab", async () => {
    const stored: Record<string, unknown>[] = [];
    const listeners: ((s: { tabId: number }, r: string) => Promise<void>)[] = [];
    const chrome = {
      debugger: { onDetach: { addListener: (f: (typeof listeners)[number]) => listeners.push(f) } },
      storage: { local: { set: async (o: Record<string, unknown>) => void stored.push(o) } },
    };
    const start = bg.indexOf("chrome.debugger.onDetach.addListener(");
    expect(start).toBeGreaterThanOrEqual(0);
    const listener = bg.slice(start, bg.indexOf("\n});\n", start) + 4);
    new Function(
      "chrome",
      `const attached = new Map(), owners = new Map(), guards = new Set([5]), recentlyClosed = new Set();
       function forgetTabState() {} function persistAttached() {} function sendTo() {} function scheduleRecompute() {}
       ${listener}`,
    )(chrome);
    await listeners[0]!({ tabId: 5 }, "canceled_by_user");
    expect(stored).toEqual([{ paused: true }]);
    await listeners[0]!({ tabId: 6 }, "canceled_by_user"); // neither shared nor held: not the extension's bar
    await listeners[0]!({ tabId: 5 }, "target_closed");
    expect(stored).toEqual([{ paused: true }]);
  });

  test("the replacement tab cannot be opened through the debugger: Chrome opens the address, the user is not left on a blank page", async () => {
    const log: unknown[] = [];
    const chrome = {
      tabs: {
        get: async (id: number) => ({ id, url: "https://sap.example.com/sap/bc/gui/sap/its/webgui", windowId: 1, index: 0 }),
        create: async () => ({ id: 9 }),
        update: async (id: number, p: unknown) => void log.push(["update", id, p]),
        remove: async (id: number) => void log.push(["remove", id]),
      },
      debugger: {
        attach: async ({ tabId }: { tabId: number }) => {
          if (tabId === 9) throw new Error("Cannot access a chrome:// URL");
        },
        sendCommand: async ({ tabId }: { tabId: number }, m: string, p: { url?: string }) => void log.push(["cdp", tabId, m, p?.url]),
        detach: async () => {},
      },
    };
    const replaceForUser = new Function(
      "chrome",
      "log",
      `const privateTabs = new Set(), attached = new Map(), owners = new Map(), reserved = new Map();
       function persistPrivate() {}
       async function scheduleRecompute() {}
       async function detachTab() {}
       async function tabUrl(_id, t) { return t.url; }
       function guardTab(id, o) { log.push(["guard", id, !!(o && o.attachedOwn)]); }
       ${source("replaceForUser")}
       return replaceForUser;`,
    )(chrome, log) as (tabId: number) => Promise<void>;
    await replaceForUser(3);
    expect(log).toContainEqual(["update", 9, { url: "https://sap.example.com/sap/bc/gui/sap/its/webgui" }]);
    // the guard attaches itself as soon as it can; its attach sets the service-worker bypass (tested above)
    expect(log).toContainEqual(["guard", 9, false]);
    expect(log.at(-1)).toEqual(["remove", 3]);
  });
});

describe("a shared tab between two documents (its URL blank)", () => {
  /** sendCdp and leaveOrigin with stand-ins: tab 1 is shared and attached; `urls` are its URLs over (fake) time. */
  function shared(urls: (now: number) => string) {
    let now = 0;
    const sent: unknown[] = [];
    const relay: unknown[] = [];
    const chrome = { debugger: { sendCommand: async (_t: unknown, method: string) => (sent.push(method), { ok: method }) } };
    const run = new Function(
      "chrome",
      "Date",
      "urls",
      "relay",
      `${consts("BLANK_HOLD_MS")}
       const allowedCache = new Map([[1, {}]]), attached = new Map([[1, {}]]), privateTabs = new Set(), known = new Map([[1, {}]]);
       // tab 1 is the copy on port 1's, and both copies were told of it
       const conn = { port: 1, told: new Map([[1, {}]]) }, other = { port: 2, told: new Map([[1, {}]]) };
       const conns = new Map([[1, conn], [2, other]]), owners = new Map([[1, conn]]);
       const children = new Map(), rootClientPage = new Set(), scope = { paused: false };
       let recomputeChain = Promise.resolve();
       const sleep = async (ms) => {
         if (Date.advance(ms) > 60000) throw new Error("still waiting after a minute");
       };
       async function checkCdp() {}
       async function currentTargets() { return [{ tabId: 1, type: "page", url: urls(Date.now()) }]; }
       function invalidateTargets() {}
       function isAllowedUrl(u) { return u.startsWith("https://sap.example.com/"); }
       function detachTab(id) { attached.delete(id); owners.delete(id); }
       function sendTo(c, m) { relay.push({ to: c.port, ...m }); }
       function scheduleRecompute() {}
       function noteAgentTab() {}
       function cdpError(e) { return e; }
       ${sources("rpcError", "sessionTarget", "leaveOrigin", "sendCdp")}
       const send = (m, tabId) => sendCdp(m, tabId, conn);
       return { sendCdp: send, other: (m, tabId) => sendCdp(m, tabId, other), settled: () => recomputeChain, attached };`,
    )(chrome, { now: () => now, advance: (ms: number) => (now += ms) }, urls, relay) as {
      sendCdp: (m: Record<string, unknown>, tabId: number) => Promise<{ pending: Promise<unknown> }>;
      other: (m: Record<string, unknown>, tabId: number) => Promise<{ pending: Promise<unknown> }>;
      settled: () => Promise<void>;
      attached: Map<number, unknown>;
    };
    const cdp = async (method: string) => {
      try {
        return await (await run.sendCdp({ method }, 1)).pending;
      } catch (e) {
        return (e as Error).message;
      }
    };
    return { cdp, sent, relay, run, clock: () => now };
  }

  test("only the copy that holds the tab may send it a command (#314)", async () => {
    const t = shared(() => "https://sap.example.com/app");
    await expect(t.run.other({ method: "Runtime.evaluate" }, 1)).rejects.toThrow("tab 1 is not attached");
    expect(t.sent).toEqual([]);
    expect(await t.cdp("Runtime.evaluate")).toEqual({ ok: "Runtime.evaluate" });
  });

  test("a command waits for the URL: it goes through once the URL commits to a shared site", async () => {
    const t = shared((now) => (now < 600 ? "" : "https://sap.example.com/app"));
    expect(await t.cdp("Runtime.evaluate")).toEqual({ ok: "Runtime.evaluate" });
    expect(t.clock()).toBeLessThan(1500);
    expect(t.relay).toEqual([]);
  });

  test("a URL still blank after the hold: the command is refused and the tab is detached, the relay told", async () => {
    const t = shared(() => "");
    expect(await t.cdp("Runtime.evaluate")).toContain("left the shared sites");
    expect(t.clock()).toBeGreaterThanOrEqual(1500);
    expect(t.sent).toEqual([]);
    expect(t.run.attached.has(1)).toBe(false);
    await t.run.settled();
    expect(t.relay).toEqual([
      { to: 1, type: "tabRemoved", tabId: 1, reason: "left_origin" },
      { to: 2, type: "tabRemoved", tabId: 1, reason: "left_origin" },
    ]);
  });

  test("a URL that commits off the shared sites: the command is refused and the tab is detached", async () => {
    const t = shared((now) => (now < 300 ? "" : "https://evil.example.com/"));
    expect(await t.cdp("Runtime.evaluate")).toContain("left the shared sites");
    expect(t.sent).toEqual([]);
    expect(t.run.attached.has(1)).toBe(false);
    await t.run.settled();
    expect(t.relay).toEqual([
      { to: 1, type: "tabRemoved", tabId: 1, reason: "left_origin" },
      { to: 2, type: "tabRemoved", tabId: 1, reason: "left_origin" },
    ]);
  });

  test("the tab stays shared while blank only for BLANK_HOLD_MS, and only if it was shared and attached", () => {
    const recomputes: number[] = [];
    const run = new Function(
      "setTimeout",
      `${consts("BLANK_HOLD_MS")}
       const known = new Map([[1, { url: "https://sap.example.com/app" }], [2, { url: "https://evil.example.com/" }], [3, { url: "https://sap.example.com/app" }]]);
       const attached = new Map([[1, {}], [2, {}]]), privateTabs = new Set(), blankSince = new Map();
       function isAllowedUrl(u) { return u.startsWith("https://sap.example.com/"); }
       function scheduleRecompute() {}
       ${sources("holdBlank")}
       return holdBlank;`,
    )((_f: unknown, ms: number) => recomputes.push(ms)) as (tabId: number, s: unknown, now: number) => boolean;
    expect(run(1, {}, 1000)).toBe(true);
    expect(run(1, {}, 2499)).toBe(true);
    expect(run(1, {}, 2500)).toBe(false);
    // A recompute comes after the hold, to end it without another event.
    expect(recomputes).toEqual([1550]);
    expect(run(2, {}, 1000)).toBe(false); // it was not on a shared site
    expect(run(3, {}, 1000)).toBe(false); // not attached
  });
});

describe("a logon looks at a tab the relay is still attaching", () => {
  /** withOwnDebugger with a tab whose attach by the relay is still under way; `outcome` ends that attach. */
  function setup(outcome: "attached" | "held back") {
    const attached = new Set<number>();
    const attaching = new Map<number, Promise<void>>();
    const log: string[] = [];
    let end!: () => void;
    const relayAttach = new Promise<void>((resolve, reject) => (end = () => (outcome === "attached" ? (attached.add(5), resolve()) : reject(new Error("the tab is held back"))))).finally(() => attaching.delete(5));
    relayAttach.catch(() => {}); // the relay's own request handles its refusal
    attaching.set(5, relayAttach);
    const chrome = {
      debugger: {
        attach: async () => {
          // Chrome: one session per tab and extension.
          if (attached.has(5)) throw new Error("Another debugger is already attached to the tab");
          log.push("attach");
        },
        detach: async () => void log.push("detach"),
      },
    };
    const withOwnDebugger = new Function("chrome", "attached", "attaching", `${source("withOwnDebugger")}\nreturn withOwnDebugger;`)(chrome, attached, attaching) as (tabId: number, f: () => Promise<string>) => Promise<string>;
    return { withOwnDebugger, log, end };
  }

  test("it waits for that attach and probes through the relay's session, not a second one", async () => {
    const { withOwnDebugger, log, end } = setup("attached");
    const seen = withOwnDebugger(5, async () => (log.push("probe"), "multi"));
    await flush();
    expect(log).toEqual([]);
    end();
    expect(await seen).toBe("multi");
    expect(log).toEqual(["probe"]);
  });

  test("an attach that ends without a session (the tab held back): the logon attaches its own", async () => {
    const { withOwnDebugger, log, end } = setup("held back");
    const seen = withOwnDebugger(5, async () => (log.push("probe"), "multi"));
    end();
    expect(await seen).toBe("multi");
    expect(log).toEqual(["attach", "probe", "detach"]);
  });
});

// Log on from the side panel: the panel keeps the window's focus, so the logon page never has it
// (document.hasFocus() is false) and the extension refused to type ("The logon page looks different
// from SAP's"). The logon turns on focus emulation in its own tab before it types.
//
// The real-Chrome tests cannot show this: Playwright turns focus emulation on in every page it sees.
describe("a logon from the side panel types into a page that has no focus", () => {
  const start = bg.indexOf("async function doLogonSteps(");
  /** The logon itself (doLogonSteps), up to the next top-level function. */
  const logon = bg.slice(start, bg.slice(start + 1).search(/\n(async )?function /) + start + 1);

  test("the logon tab gets focus emulation after attaching, before anything is typed", () => {
    const attach = logon.indexOf('chrome.debugger.attach({ tabId }, "1.3")');
    const emulate = logon.indexOf('"Emulation.setFocusEmulationEnabled", { enabled: true }');
    const typed = logon.indexOf("typeInto(");
    expect(attach).toBeGreaterThan(0);
    expect(emulate).toBeGreaterThan(attach);
    expect(typed).toBeGreaterThan(emulate);
  });

  test("typing still needs the field focused in the system's own top page", () => {
    const focus = bg.slice(bg.indexOf("const FOCUS ="), bg.indexOf("})()`;", bg.indexOf("const FOCUS =")));
    expect(focus).toContain("window.top !== window");
    expect(focus).toContain("document.activeElement === e && document.hasFocus()");
  });
});

describe("a system that is not reachable", () => {
  /** noteNavError and watch, with a tab whose probe answers `probed`; `logonTabs` holds tab 4. */
  function setup(probed: Record<string, unknown> = { kind: "loading" }) {
    const run = new Function(
      "probed",
      `const logonTabs = new Set([4]);
       const navErrors = new Map();
       const sleep = (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 5)));
       async function probe() { return probed; }
       ${consts("CANNOT_CONNECT", "cannotConnect")}
       ${source("noteNavError")}
       ${source("watch")}
       return { noteNavError, watch, navErrors };`,
    );
    return run(probed) as {
      noteNavError: (tabId: number, method: string, params: Record<string, unknown>) => void;
      watch: (tabId: number, ms: number, pick: (s: { kind: string }) => unknown) => Promise<{ kind: string; error?: string; host?: string }>;
      navErrors: Map<number, unknown>;
    };
  }
  const neverPicked = () => null;

  test("Chrome's error page in the main frame ends the wait at once, with Chrome's reason", async () => {
    const t = setup();
    t.noteNavError(4, "Network.loadingFailed", { requestId: "L1", type: "Document", errorText: "net::ERR_NAME_NOT_RESOLVED", canceled: false });
    t.noteNavError(4, "Page.frameNavigated", { frame: { id: "F", loaderId: "L1", url: "chrome-error://chromewebdata/", unreachableUrl: "http://old-ecc.example.com/sap" } });
    // At once: the wait ends on its first turn, before it looks at the page (no probe, no pause), not after a time.
    let looks = 0;
    expect(await t.watch(4, 60_000, () => (looks++, null))).toEqual({ kind: "unreachable", error: "net::ERR_NAME_NOT_RESOLVED" });
    expect(looks).toBe(0);
  });

  test("a frame inside the page, a canceled load, or a page that loaded: SAP is still waited for", async () => {
    const t = setup();
    t.noteNavError(4, "Network.loadingFailed", { requestId: "L2", type: "Document", errorText: "net::ERR_ABORTED", canceled: true });
    t.noteNavError(4, "Network.loadingFailed", { requestId: "L3", type: "Image", errorText: "net::ERR_CONNECTION_REFUSED" });
    t.noteNavError(4, "Page.frameNavigated", { frame: { id: "C", parentId: "F", loaderId: "L4", unreachableUrl: "http://elsewhere/" } });
    t.noteNavError(4, "Page.frameNavigated", { frame: { id: "F", loaderId: "L5", url: "http://ecc.example.com/sap" } });
    expect((await t.watch(4, 30, neverPicked)).kind).toBe("timeout");
  });

  for (const error of ["net::ERR_NAME_NOT_RESOLVED", "net::ERR_CONNECTION_REFUSED", "net::ERR_CONNECTION_TIMED_OUT", "net::ERR_ADDRESS_UNREACHABLE", "net::ERR_INTERNET_DISCONNECTED", "net::ERR_PROXY_CONNECTION_FAILED"]) {
    test(`${error}: Chrome could not connect, so the wait ends`, async () => {
      const t = setup();
      t.noteNavError(4, "Network.loadingFailed", { requestId: "L1", type: "Document", errorText: error, canceled: false });
      t.noteNavError(4, "Page.frameNavigated", { frame: { id: "F", loaderId: "L1", unreachableUrl: "http://old-ecc.example.com/sap" } });
      expect(await t.watch(4, 60_000, neverPicked)).toEqual({ kind: "unreachable", error });
    });
  }

  // The address is right and the user acts in the tab: Proceed past a certificate warning (self-signed lab and
  // internal systems), an address the company's policy blocks, a load the user stopped, an HTTP error status.
  for (const error of ["net::ERR_CERT_AUTHORITY_INVALID", "net::ERR_CERT_COMMON_NAME_INVALID", "net::ERR_BLOCKED_BY_ADMINISTRATOR", "net::ERR_ABORTED", "net::ERR_HTTP_RESPONSE_CODE_FAILURE", "Detached while handling command."]) {
    test(`${error}: not 'unreachable', the tab stays for the user and SAP is still waited for`, async () => {
      // The probe sees Chrome's error page (a plain page on "chromewebdata", as for every other use of the probe).
      const t = setup({ kind: "page", host: "chromewebdata", mark: false, title: "", chromeError: true });
      t.noteNavError(4, "Network.loadingFailed", { requestId: "L1", type: "Document", errorText: error, canceled: false });
      t.noteNavError(4, "Page.frameNavigated", { frame: { id: "F", loaderId: "L1", unreachableUrl: "https://ecc.example.com/sap" } });
      expect(t.navErrors.get(4)).toMatchObject({ failed: false });
      const seen: string[] = [];
      const r = await t.watch(4, 30, (s) => (seen.push(s.kind), null));
      expect(r.kind).toBe("timeout");
      expect(seen.length).toBeGreaterThan(0);
      expect(seen.every((k) => k === "page")).toBe(true);
    });
  }

  test("the error page found by the probe ends the wait only on an error where Chrome could not connect", async () => {
    const t = setup({ kind: "page", host: "chromewebdata", chromeError: true });
    // Page.navigate's own errorText, its frame events missed: recorded only when Chrome could not connect.
    t.navErrors.set(4, { failed: false, error: "net::ERR_CONNECTION_REFUSED", byRequest: new Map() });
    expect(await t.watch(4, 60_000, neverPicked)).toEqual({ kind: "unreachable", error: "net::ERR_CONNECTION_REFUSED" });
    t.navErrors.set(4, { failed: false, error: "", byRequest: new Map() });
    expect((await t.watch(4, 30, neverPicked)).kind).toBe("timeout");
  });

  test("the probe reads Chrome's error page as a plain page (marked), and finds nothing to type into there", () => {
    const probe = bg.slice(bg.indexOf("const PROBE = `") + "const PROBE = `".length, bg.indexOf("`;", bg.indexOf("const PROBE = `")));
    const doc = { readyState: "complete", title: "old-ecc.example.com", documentElement: { hasAttribute: () => false }, querySelectorAll: () => [] };
    const r = new Function("document", "location", `return ${probe.replace(/\\\\/g, "\\")}`)(doc, { protocol: "chrome-error:", hostname: "chromewebdata" });
    expect(r).toEqual({ kind: "page", host: "chromewebdata", mark: false, title: "old-ecc.example.com", chromeError: true });
  });

  test("Page.navigate: only an error where Chrome could not connect counts; a rejection (tab closed, debugger detached) does not", () => {
    const steps = source("doLogonSteps");
    const nav = steps.slice(steps.indexOf('"Page.navigate"'), steps.indexOf("await sleep(300)"));
    expect(nav).toContain("r && cannotConnect(r.errorText) && navErrors.set(");
    expect(nav).toMatch(/\(\) => \{\},\s*\)/);
    expect(nav).not.toContain("failed: true, error: String(");
  });

  test("the agent is told the system, its host and Chrome's reason, and what to ask the user", () => {
    const agentText = new Function(`${consts("LOGON_TIMEOUT_MS")}\n${source("hostOfUrl")}\n${source("agentText")}\nreturn agentText;`)() as (r: string, sys: object, msg?: string, extra?: object) => string;
    const text = agentText("unreachable", { name: "Old ECC", url: "http://old-ecc.example.com:8000/sap/bc/gui/sap/its/webgui", user: "JDOE" }, "net::ERR_NAME_NOT_RESOLVED");
    expect(text).toBe(
      "Old ECC is not reachable at old-ecc.example.com:8000 (net::ERR_NAME_NOT_RESOLVED): Chrome could not load its page. Ask the user to check the address (or VPN), or to edit or remove Old ECC in the extension's side panel. Do not retry before that.",
    );
  });

  test("the logon stops on it, keeps it on the system's row, and closes the tab that shows only Chrome's error page", () => {
    const steps = source("doLogonSteps");
    expect(steps.match(/if \(state\.kind === "unreachable"\) throw unreachable\(state\);/g)).toHaveLength(2);
    // Page.navigate is not awaited: a host that never answers would hold it past every timeout.
    expect(steps).not.toMatch(/await chrome\.debugger\.sendCommand\(\{ tabId \}, "Page\.navigate"/);
    expect(steps).toMatch(/if \(closeTab\) \{[\s\S]{0,300}chrome\.tabs\.remove\(tabId\)/);
    expect(source("doLogon")).toContain('"unreachable"');
    expect(bg).toMatch(/if \(logonTabs\.has\(tabId\) && !source\.sessionId\) noteNavError\(tabId, method, params \|\| \{\}\);/);
  });
});

describe("one copy of the server per tab (#314)", () => {
  /** handleRequest with two copies connected (ports 1 and 2), a copy that left (3), and attaches that end when the test says. */
  function copies() {
    const calls: string[] = [];
    const ends = new Map<number, (fail?: boolean) => void>();
    const run = new Function(
      "calls",
      "ends",
      `const A = { port: 1 }, B = { port: 2 }, gone = { port: 3 };
       const conns = new Map([[1, A], [2, B]]);
       const owners = new Map(), reserved = new Map(), attached = new Set();
       async function attachFor(tabId, conn) {
         calls.push("attach " + tabId + " for " + conn.port);
         const failed = await new Promise((r) => ends.set(tabId, r));
         if (failed) throw new Error("cannot attach to tab " + tabId);
         attached.add(tabId);
         return { tabId };
       }
       async function detachTab(tabId) { calls.push("detach " + tabId); attached.delete(tabId); owners.delete(tabId); }
       async function resetSession(tabId) { calls.push("new session " + tabId); attached.delete(tabId); }
       function reoffer(tabId, from) { calls.push("offered " + tabId + " by " + from.port); }
       ${sources("rpcError", "requireTabId", "holderOf", "heldByOther", "handleRequest")}
       return { A, B, gone, owners, reserved, attached, ask: (conn, m) => handleRequest(m, conn) };`,
    )(calls, ends) as {
      A: object;
      B: object;
      gone: object;
      owners: Map<number, { port: number }>;
      reserved: Map<number, { conn: object; until: number }>;
      attached: Set<number>;
      ask: (conn: object, m: Record<string, unknown>) => Promise<unknown>;
    };
    const end = async (tabId: number, fail = false) => {
      while (!ends.has(tabId)) await flush();
      const f = ends.get(tabId)!;
      ends.delete(tabId);
      f(fail);
    };
    return { calls, end, ...run };
  }
  const refusal = (p: Promise<unknown>) => p.then(
    () => null,
    (e: Error & { reason?: string; copy?: number }) => ({ message: e.message, reason: e.reason, copy: e.copy }),
  );

  test("a tab is claimed before its attach is awaited: a second copy's attach on its way is refused, and told which copy has it", async () => {
    const c = copies();
    const first = c.ask(c.A, { type: "attach", tabId: 5 });
    const second = refusal(c.ask(c.B, { type: "attach", tabId: 5 }));
    await c.end(5);
    expect(await first).toEqual({ tab: { tabId: 5 } });
    expect(await second).toEqual({ message: "tab 5 is not shared with this copy of sap-ui-automation: another copy (port 1) uses it. One copy drives a tab at a time.", reason: "other_copy", copy: 1 });
    expect(c.calls).toEqual(["attach 5 for 1"]);
    expect(c.owners.get(5)).toBe(c.A as { port: number });
    // The same copy asking again gets the tab, as before.
    const again = c.ask(c.A, { type: "attach", tabId: 5 });
    await c.end(5);
    expect(await again).toEqual({ tab: { tabId: 5 } });
  });

  test("only the copy that holds a tab lets it go; then the others are offered it", async () => {
    const c = copies();
    const first = c.ask(c.A, { type: "attach", tabId: 5 });
    await c.end(5);
    await first;
    expect(await c.ask(c.B, { type: "detach", tabId: 5 })).toEqual({});
    expect(c.calls).toEqual(["attach 5 for 1"]);
    expect(await c.ask(c.A, { type: "detach", tabId: 5 })).toEqual({});
    expect(c.calls).toEqual(["attach 5 for 1", "detach 5", "offered 5 by 1"]);
    expect(c.owners.has(5)).toBe(false);
  });

  test("a tab a copy logged on in is its to take first, until its wait is over; a copy that left holds nothing", async () => {
    const c = copies();
    c.reserved.set(6, { conn: c.B, until: Date.now() + 60_000 });
    expect((await refusal(c.ask(c.A, { type: "attach", tabId: 6 })))?.copy).toBe(2);
    c.reserved.set(6, { conn: c.B, until: Date.now() - 1 });
    const late = c.ask(c.A, { type: "attach", tabId: 6 });
    await c.end(6);
    expect(await late).toEqual({ tab: { tabId: 6 } });
    // An owner that is no longer connected (its relay closed while its attach was on its way) holds nothing.
    c.owners.set(7, c.gone as { port: number });
    const taken = c.ask(c.A, { type: "attach", tabId: 7 });
    await c.end(7);
    expect(await taken).toEqual({ tab: { tabId: 7 } });
    // A request of a copy that left is not run.
    expect((await refusal(c.ask(c.gone, { type: "attach", tabId: 8 })))?.message).toBe("the server disconnected");
  });

  test("a tab still attached for a copy that left gets a debugger session of its own before another copy takes it (review)", async () => {
    const c = copies();
    // Copy 3 left while its tabs were let go one by one: tab 7 is still attached for it.
    c.owners.set(7, c.gone as { port: number });
    c.attached.add(7);
    const taken = c.ask(c.A, { type: "attach", tabId: 7 });
    await c.end(7);
    expect(await taken).toEqual({ tab: { tabId: 7 } });
    expect(c.calls).toEqual(["new session 7", "attach 7 for 1"]);
  });

  test("an attach that fails offers the tab again, to the copies refused meanwhile (review)", async () => {
    const c = copies();
    const first = refusal(c.ask(c.A, { type: "attach", tabId: 5 }));
    expect((await refusal(c.ask(c.B, { type: "attach", tabId: 5 })))?.copy).toBe(1);
    await c.end(5, true);
    expect((await first)?.message).toBe("cannot attach to tab 5");
    expect(c.owners.has(5)).toBe(false);
    expect(c.calls).toEqual(["attach 5 for 1", "offered 5 by 1"]);
  });

  test("events go to the copy that holds the tab; tab announcements and settings to every copy", () => {
    expect(source("forward")).toContain("sendTo(owners.get(tabId), msg);");
    expect(source("dropChild")).toContain("sendTo(owners.get(tabId), msg);");
    const onDetach = bg.slice(bg.indexOf("chrome.debugger.onDetach.addListener("), bg.indexOf("\n});\n", bg.indexOf("chrome.debugger.onDetach.addListener(")));
    expect(onDetach).toContain('sendTo(owner, { type: "detached", tabId, reason });');
    expect(source("recompute")).toContain("for (const c of conns.values()) {");
    expect(source("sendSettings")).toContain("for (const c of conn ? [conn] : [...conns.values()]) sendTo(c, msg);");
    // The answer to a request goes back on the socket it came on.
    expect(source("onRelayMessage")).toContain("(result) => sendTo(conn, { id: m.id, result }),");
  });
});

describe("who takes a tab after it was let go (#314 review)", () => {
  test("a tab detached because it left the shared sites (or a logon page, a pause) goes back to its copy first; one let go does not", async () => {
    const run = new Function(
      "chrome",
      `const A = { port: 1 };
       const owners = new Map([[5, A], [6, A]]), reserved = new Map(), attached = new Set([5, 6]), attachedTargets = new Map();
       function forgetTabState() {} function persistAttached() {}
       ${source("detachTab")}
       return { detachTab, reserved };`,
    )({ debugger: { detach: async () => {} } }) as { detachTab: (id: number, release?: boolean) => Promise<boolean>; reserved: Map<number, { conn: { port: number }; until: number }> };
    await run.detachTab(5);
    await run.detachTab(6, true);
    expect([...run.reserved].map(([t, r]) => [t, r.conn.port, r.until])).toEqual([[5, 1, Infinity]]);
  });

  test("a new tab opened from a tab a copy holds (an /o session, a popup) is that copy's first; any other new tab is anyone's", () => {
    const run = new Function(
      `const A = { port: 1 };
       const conns = new Map([[1, A]]), owners = new Map([[5, A]]), reserved = new Map(), known = new Map([[5, {}]]);
       ${sources("holderOf", "reserveForOpeners")}
       reserveForOpeners(new Map([[5, { tabId: 5 }], [8, { tabId: 8, openerTabId: 5 }], [9, { tabId: 9, openerTabId: 4 }], [10, { tabId: 10 }]]));
       return [...reserved].map(([t, r]) => [t, r.conn.port, r.until]);`,
    )() as unknown[];
    expect(run).toEqual([[8, 1, Infinity]]);
  });

  test("a reservation that ran out offers the tab to every copy again, unless someone holds it", () => {
    const offered: unknown[] = [];
    const run = new Function(
      "offered",
      `const A = { port: 1 };
       const conns = new Map([[1, A]]), owners = new Map(), reserved = new Map();
       function reoffer(tabId, from) { offered.push([tabId, from]); }
       ${sources("holderOf", "endReservation")}
       const r = { conn: A, until: 0 };
       reserved.set(5, r);
       endReservation(5, { conn: A, until: 0 }); // not this reservation any more: nothing
       endReservation(5, r);
       const r2 = { conn: A, until: 0 };
       reserved.set(6, r2);
       owners.set(6, A);
       endReservation(6, r2);
       return reserved.size;`,
    )(offered) as number;
    expect(run).toBe(0);
    expect(offered).toEqual([[5, null]]);
  });

  test("another copy's note that no recording runs leaves the badge of the copy that records", () => {
    const run = new Function(
      `const A = { port: 1 }, B = { port: 2 };
       const conns = new Map([[1, A], [2, B]]);
       let recording = null, recordingConn = null;
       function setRecording(r, conn = null) { recording = r; recordingConn = r ? conn : null; }
       ${source("noteRecording")}
       const seen = [];
       noteRecording({ state: "on", name: "VA03" }, A); seen.push(recording?.name ?? null);
       noteRecording(null, B); seen.push(recording?.name ?? null);
       noteRecording(null, A); seen.push(recording?.name ?? null);
       return seen;`,
    )() as unknown[];
    expect(run).toEqual(["VA03", "VA03", null]);
  });

  test("the side panel says what the copy working in the agent's tab may do; else never 'saves are off' while a copy may save", () => {
    const run = new Function(
      `const off = { agent: "Claude", policy: { write: "off" }, at: 3 }, on = { agent: "Codex", policy: { write: "on" }, at: 1 }, listed = { agent: "Cursor", policy: { write: "listed" }, at: 2 };
       const A = { port: 1, panel: off }, B = { port: 2, panel: on }, C = { port: 3, panel: listed };
       const conns = new Map([[1, A], [2, B], [3, C]]), owners = new Map([[5, A]]);
       let agentTab = null, panelInfo = off;
       ${consts("SAVES_RANK")}
       ${source("shownInfo")}
       const seen = [shownInfo().agent];
       conns.delete(2);
       seen.push(shownInfo().agent);
       agentTab = { tabId: 5 };
       seen.push(shownInfo().agent);
       conns.clear();
       seen.push(shownInfo().agent);
       return seen;`,
    )() as unknown[];
    expect(run).toEqual(["Codex", "Cursor", "Claude", "Claude"]);
  });
});
