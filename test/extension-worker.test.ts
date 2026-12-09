/**
 * The extension's service worker (extension/background.js), a function at a time, with stand-ins
 * for chrome.*: how it boots after a restart and how often it asks a relay that said no.
 * extension-chrome.test.ts runs the whole worker in Chromium.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const bg = readFileSync(resolve(import.meta.dir, "../extension/background.js"), "utf8");

/** The source of a top-level function of background.js. */
function source(name: string): string {
  const start = bg.search(new RegExp(`^(async )?function ${name}\\(`, "m"));
  expect(start).toBeGreaterThanOrEqual(0);
  return bg.slice(start, bg.indexOf("\n}\n", start) + 2);
}
/** The top-level `const` lines of background.js with these names (those that exist). */
const consts = (...names: string[]) => names.map((n) => bg.match(new RegExp(`^const ${n} = .*$`, "m"))?.[0] ?? "").join("\n");
const flush = () => new Promise((r) => setTimeout(r, 0));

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
    const boot = bg.slice(bg.indexOf("const bootInfo = "));
    expect(boot).toMatch(/const leftoversReleased = releaseLeftovers\(\)/);
    expect(boot).toMatch(/restorePrivate\(leftoversReleased\)/);
    expect(boot.match(/releaseLeftovers\(\)/g)).toHaveLength(1);
  });
});

describe("looking for the server", () => {
  /** ensureConnected and scheduleRetry, with a scan that ends in `reason`; returns the delay to the next try. */
  async function retryAfter(reason: string): Promise<number> {
    const delays: number[] = [];
    const run = new Function(
      "scanResult",
      "setTimeout",
      `${consts("MAX_BACKOFF_MS", "MAX_REFUSED_BACKOFF_MS", "REFUSALS")}
       let ws = null, connecting = null, failures = 0, retryTimer = null, nextScanAt = 0;
       const status = { state: "starting" };
       async function scan() { status.state = scanResult; return false; }
       ${source("scheduleRetry")}
       ${source("ensureConnected")}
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
});

describe("leftovers", () => {
  test("no write-only state, unused list or ignored argument; the side panel is not called a popup", () => {
    expect(bg).not.toMatch(/\bwsPort\b/);
    expect(bg).not.toMatch(/^const KINDS = /m);
    expect(bg).not.toMatch(/noteAgentTab\([^)]*,/);
    expect(bg).not.toMatch(/popup/i);
  });
});

/** These top-level functions of background.js, those that exist (a fix may split one in two). */
const sources = (...names: string[]) => names.filter((n) => new RegExp(`^(async )?function ${n}\\(`, "m").test(bg)).map(source).join("\n");

describe("reconnecting", () => {
  test("a reconnect ends what waited on the old server: its requests fail at once, its recording badge goes", async () => {
    const calls: string[] = [];
    const run = new Function(
      "calls",
      `let sock = { close() { calls.push("close"); sock.onclose && sock.onclose(); } };
       let ws = sock, chan = {}, serverRequests = ["record"], pingTimer = 1, known = new Map([[1, {}]]);
       let connecting = null, failures = 3, nextScanAt = 99;
       const serverPending = new Map();
       let recording = { state: "on" };
       function setRecording(r) { recording = r; }
       async function detachAll() { calls.push("detachAll"); }
       function clearInterval() {}
       function setStatus() {}
       function scheduleRetry() { calls.push("retry"); }
       const status = { port: 1 };
       async function ensureConnected(o) { calls.push("ensure:" + o.force); return true; }
       ${sources("dropConnection", "teardown", "reconnect")}
       // the socket's close event, as adopt() sets it
       sock.onclose = () => teardown(sock, "disconnected", false);
       let error = null;
       serverPending.set(1, { resolve() {}, reject(e) { error = e.message; } });
       return reconnect().then(() => ({ error, pending: serverPending.size, recording, pingTimer, ws, serverRequests, known: known.size }));`,
    );
    const r = await run(calls);
    expect(r).toEqual({ error: "The agent disconnected.", pending: 0, recording: null, pingTimer: null, ws: null, serverRequests: [], known: 0 });
    // the old socket's close is not taken for a lost server: no second backoff on top of the reconnect
    expect(calls).not.toContain("retry");
    expect(calls).toContain("close");
    expect(calls.at(-1)).toBe("ensure:true");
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
  async function guard(paused: { now: boolean }, rounds = 4, o: { failAttaches?: number; kinds?: string[] } = {}) {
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
    const probe = async () => (session ? { kind: kinds.shift() ?? "logon" } : { kind: "loading", unreadable: true });
    const privateTabs = new Set<number>();
    const guardTab = new Function(
      "chrome",
      "privateTabs",
      "paused",
      "probe",
      `${consts("PASSWORD_KINDS")}
       const guards = new Set(), logonTabs = new Set(), attached = new Map();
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
    )(chrome, privateTabs, paused, probe) as (tabId: number, o?: Record<string, boolean>) => Promise<void>;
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
      `const attached = new Map(), guards = new Set([5]), recentlyClosed = new Set();
       function forgetTabState() {} function persistAttached() {} function send() {} function scheduleRecompute() {}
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
      `const privateTabs = new Set(), attached = new Map();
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
