/**
 * Sessions: the list and how a call names one, an id that is gone, one call at a time per session (a call keeps to
 * the session it queued for), what is forgotten when a session id is another logon, and parallel sessions (/o and
 * newSession) on SAP GUI and Web GUI. The real server on fake surfaces; no SAP and no browser.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { normalizeAction } from "../../src/guard/action.js";
import { policyFromEnv } from "../../src/guard/guard.js";
import type { Action, Assessment, Driver, SessionInfo } from "../../src/core/types.js";
import { Ledger, type LedgerEntry } from "../../src/act/ledger.js";
import { createServer } from "../../src/mcp/server.js";
import { SessionState } from "../../src/mcp/session-state.js";
import { noSessionHint } from "../../src/surfaces/browser/chrome.js";
import { type ExtensionInfo, heldElsewhere } from "../../src/surfaces/browser/extension/index.js";
import { FakeSurface } from "../helpers/fakes.js";

// A desktop-open lock of this file's own keeps other test workers and a live server out.
const scopeWas = process.env.SAP_TEST_OPEN_LOCK_SCOPE;
beforeAll(() => { process.env.SAP_TEST_OPEN_LOCK_SCOPE = `${import.meta.path}:${process.pid}`; });
afterAll(() => {
  if (scopeWas === undefined) delete process.env.SAP_TEST_OPEN_LOCK_SCOPE;
  else process.env.SAP_TEST_OPEN_LOCK_SCOPE = scopeWas;
});

/** Save (key 11) commits; everything else navigates. */
const assess = (a: Action): Assessment => (a.do === "key" && a.key === 11 ? { risk: "commit", reason: "key 11: Save" } : { risk: "navigate", reason: a.do });

/** The server on one Web GUI surface, writes off unless `env` says otherwise. */
async function setup(env: Record<string, string> = {}) {
  const surface = new FakeSurface("webgui");
  const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off", ...env }), surfaces: [surface], pollMs: 5 });
  const client = new Client({ name: "test", version: "0" }, { capabilities: {} });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { type: string; text?: string }[] };
    return { error: r.isError === true, text: r.content.map((c) => c.text ?? `<${c.type}>`).join("\n") };
  };
  return { surface, client, call };
}

describe("no session open (SAP_BROWSER=extension, review of #357)", () => {
  test("the tabs another copy holds: sap_look and sap_act say so, and point a chat to sap_logon for a tab of its own", async () => {
    // As the Web GUI surface does in extension mode (chrome.ts noSessionHint), with the relay's count of tabs held elsewhere.
    const surface = Object.assign(new FakeSurface("webgui"), { whenEmpty: () => noSessionHint({ SAP_BROWSER: "extension" }, () => heldElsewhere({ elsewhere: { tabs: 1, ports: [47823] } } as ExtensionInfo)) });
    const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off" }), surfaces: [surface], pollMs: 5 });
    const client = new Client({ name: "test", version: "0" }, { capabilities: {} });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const call = async (name: string, args: Record<string, unknown> = {}) => ((await client.callTool({ name, arguments: args })) as { content: { text?: string }[] }).content.map((c) => c.text ?? "").join("\n");
    for (const r of [await call("sap_look"), await call("sap_act", { do: "okcode", value: "/nVA03" })]) {
      expect(r).toContain("No open SAP session found. 1 SAP tab is held by another copy of sap-ui-automation (port 47823)");
      expect(r).toContain("In a chat, sap_logon opens a tab of the chat's own.");
      expect(r).toContain("sap-ui-automation daemon stop");
    }
  });
});

describe("session list", () => {
  test("shows the origin of browser sessions, and discovery errors", async () => {
    const { surface, call } = await setup();
    surface.add({ id: "chrome:1", system: "ABA", url: "https://myhost:44300/sap/bc/gui/sap/its/webgui", where: "browser tab 'SAP'" });
    expect((await call("sap_sessions")).text).toContain("origin=https://myhost:44300");
    surface.failWith = "No Chrome to attach to.";
    expect((await call("sap_sessions")).text).toContain("webgui: No Chrome to attach to.");
    const look = await call("sap_look");
    expect(look.error).toBe(true);
    expect(look.text).toContain("No Chrome to attach to.");
    expect(look.text).not.toContain("Open SAP GUI");
  });
  test("a surface name selects a session", async () => {
    const { surface, call } = await setup();
    surface.add({ id: "chrome:1", system: "ABA", transaction: "VA03" });
    expect((await call("sap_use", { session: "webgui" })).text).toContain("SCREEN VA03");
    const one = await call("sap_look", { session: "fiori" });
    expect(one.error).toBe(true);
    expect(one.text).toContain("sap_sessions");
    expect(one.text).not.toContain("SCREEN");
  });
  test("with several sessions open, a name that matches none is still an error", async () => {
    const { surface, call } = await setup();
    surface.add({ id: "chrome:1", system: "ABA", transaction: "VA03" });
    surface.add({ id: "chrome:2", system: "XYZ", transaction: "VA01" });
    for (const tool of ["sap_look", "sap_use", "sap_screenshot"]) {
      const r = await call(tool, { session: "sapgui" });
      expect([tool, r.error]).toEqual([tool, true]);
      expect(r.text).toContain('No open SAP session matches "sapgui"');
    }
  });
  test("explicit unmatched targets cannot act, read, or select the only open session", async () => {
    const { surface, call } = await setup();
    surface.add({ id: "chrome:1", system: "ABA", transaction: "VA03" });
    for (const session of ["sapgui", "S4H"]) {
      for (const tool of ["sap_look", "sap_act", "sap_screenshot", "sap_use"]) {
        const args = tool === "sap_act" ? { do: "set", id: "ctxtA", value: "1", session } : { session };
        const r = await call(tool, args);
        expect(r.error).toBe(true);
        expect(r.text).toContain("sap_sessions");
      }
    }
    expect(surface.log).toHaveLength(0);
  });
});

describe('"session" that names no session: "", "active", "current", "default", "*" (M5, 2026-12-22)', () => {
  test("each tool runs in the active session, as when the field is left out", async () => {
    const { surface, call } = await setup();
    surface.add({ id: "chrome:1", system: "ABA", transaction: "VA03" });
    surface.add({ id: "chrome:2", system: "XYZ", transaction: "VA01" });
    await call("sap_use", { session: "chrome:2" });
    for (const session of ["", "active", "current", "default", "*"]) {
      const look = await call("sap_look", { session });
      expect([session, look.error]).toEqual([session, false]);
      expect(look.text).toContain("SCREEN VA01");
      const act = await call("sap_act", { do: "set", id: "ctxtA", value: "1", session });
      expect([session, act.error]).toEqual([session, false]);
    }
    expect(surface.acts()).toHaveLength(5);
  });
});

describe("a session id that is gone", () => {
  /** A server with a Fiori and a Web GUI surface. */
  async function two() {
    const fiori = new FakeSurface("fiori");
    const webgui = new FakeSurface("webgui");
    const { server } = createServer({ policy: policyFromEnv({}), surfaces: [fiori, webgui] });
    const client = new Client({ name: "test", version: "0" }, { capabilities: {} });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { type: string; text?: string }[] };
      return { error: r.isError === true, text: r.content.map((c) => c.text ?? `<${c.type}>`).join("\n") };
    };
    return { fiori, webgui, call };
  }
  test("an old tab id cannot read or act on the only remaining session of its surface", async () => {
    const { fiori, webgui, call } = await two();
    fiori.add({ id: "chrome:OLD", system: "S4H", transaction: "Shell-home" });
    webgui.add({ id: "chrome:W1", system: "ABA", transaction: "VA03" });
    expect((await call("sap_look", { session: "chrome:OLD" })).error).toBe(false);
    // The tab was opened again: a new id.
    fiori.sessions = [];
    fiori.add({ id: "chrome:NEW", system: "S4H", transaction: "Shell-home" });
    const look = await call("sap_look", { session: "chrome:OLD" });
    expect(look.error).toBe(true);
    expect(look.text).toContain("sap_sessions");
    const act = await call("sap_act", { do: "set", id: "x", value: "1", session: "chrome:OLD" });
    expect(act.error).toBe(true);
    expect(fiori.acts()).toHaveLength(0);
    expect(webgui.acts()).toHaveLength(0);
  });
  test("with two sessions of that surface open, it stays an error", async () => {
    const { fiori, call } = await two();
    fiori.add({ id: "chrome:OLD", system: "S4H" });
    expect((await call("sap_look", { session: "chrome:OLD" })).error).toBe(false);
    fiori.sessions = [];
    fiori.add({ id: "chrome:A", system: "S4H" });
    fiori.add({ id: "chrome:B", system: "S4H" });
    const look = await call("sap_look", { session: "chrome:OLD" });
    expect(look.error).toBe(true);
  });
});

describe("one call at a time per session", () => {
  test("two actions sent together run one after the other, and the second says it waited", async () => {
    const { surface, call } = await setup();
    surface.add({ id: "chrome:1", system: "ABA", transaction: "VA03" }, { actMs: 150 });
    await call("sap_look");
    const [a, b] = await Promise.all([call("sap_act", { action: { do: "set", id: "ctxtA", value: "4990" } }), call("sap_act", { action: { do: "key", key: 0 } })]);
    const ops = surface.log.filter((l) => l.op !== "look").map((l) => `${l.op} ${l.action?.do}`);
    expect(ops).toEqual(["assess set", "act set", "act-end set", "assess key", "act key", "act-end key"]);
    expect(a.text).not.toContain("waited");
    expect(b.text.split("\n")[0]).toMatch(/^\(This call waited 0\.\d s for the call before it on this session \(\{"do":"set","id":"ctxtA","value":"4990"\}\)/);
  });

  test("a look waits for the action under way", async () => {
    const { surface, call } = await setup();
    surface.add({ id: "chrome:1", system: "ABA" }, { actMs: 150 });
    await call("sap_look");
    surface.log.length = 0;
    await Promise.all([call("sap_act", { action: { do: "key", key: 0 } }), call("sap_look")]);
    expect(surface.log.map((l) => l.op)).toEqual(["look", "assess", "look", "act", "act-end", "look", "look"]);
  });

  test("the first calls, before any session is known, queue too", async () => {
    const { surface, call } = await setup();
    surface.add({ id: "chrome:1", system: "ABA" }, { actMs: 100 });
    await Promise.all([call("sap_act", { action: { do: "set", id: "x", value: "1" } }), call("sap_act", { action: { do: "set", id: "y", value: "2" } })]);
    const ops = surface.log.filter((l) => l.op !== "look").map((l) => l.op);
    expect(ops).toEqual(["assess", "act", "act-end", "assess", "act", "act-end"]);
  });

  test("a failing action does not block the next one", async () => {
    const { surface, call } = await setup();
    const s = surface.add({ id: "chrome:1", system: "ABA" }, { actMs: 50, failAct: new Error("boom") });
    const [a, b] = await Promise.all([call("sap_act", { action: { do: "key", key: 0 } }), call("sap_act", { action: { do: "key", key: 3 } })]);
    expect([a.error, b.error]).toEqual([true, true]);
    delete s.failAct;
    expect((await call("sap_act", { action: { do: "key", key: 0 } })).error).toBe(false);
  });

  // The ledger's day for the test below.
  const DAY = "2026-12-09";
  test("a refusal said before the queue (the command field) answers at once; its ledger line waits for the call running on the session", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sap-refused-before-"));
    try {
      const ledger = new Ledger(dir, "mcp", () => new Date(`${DAY}T10:00:00Z`), {});
      const surface = new FakeSurface("webgui");
      const events: string[] = [];
      const open = surface.open.bind(surface);
      surface.open = async (info: SessionInfo): Promise<Driver> => {
        const d = await open(info);
        const refresh = d.refresh.bind(d);
        const act = d.act.bind(d);
        d.refresh = async () => (events.push("refresh"), refresh());
        d.act = async (a) => {
          events.push("act");
          try {
            return await act(a);
          } finally {
            events.push("act-end");
          }
        };
        return d;
      };
      surface.add({ id: "chrome:1", system: "ABA", client: "800", transaction: "VA03" }, { actMs: 150 });
      const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "on" }), surfaces: [surface], ledger, pollMs: 5 });
      const client = new Client({ name: "test", version: "0" });
      const [a, b] = InMemoryTransport.createLinkedPair();
      await Promise.all([server.connect(a), client.connect(b)]);
      const act = (action: Record<string, unknown>) => client.callTool({ name: "sap_act", arguments: { action } }) as Promise<{ isError?: boolean }>;
      // The session is attached once, then a long action runs on it.
      await act({ do: "key", key: 0 });
      const long = act({ do: "press", id: "btnSLOW" });
      await new Promise((r) => setTimeout(r, 30));
      let done = false;
      void long.then(() => (done = true));
      const refused = await act({ do: "press", id: "okcd" });
      // The refusal needs no screen: it comes back at once, while the long action still runs.
      expect(done).toBe(false);
      await long;
      expect(refused.isError).toBe(true);
      // The ledger line is written in the session's turn, after the long action.
      await new Promise((r) => setTimeout(r, 50));
      const during = events.slice(events.lastIndexOf("act"), events.lastIndexOf("act-end"));
      expect(during).not.toContain("refresh");
      const lines = (await readFile(join(dir, `${DAY}.jsonl`), "utf8")).split("\n").filter(Boolean).map((l) => JSON.parse(l) as LedgerEntry);
      expect(lines.some((e) => e.outcome === "refused" && e.action.id === "okcd")).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("a call keeps to the session it queued for (review, 2026-11-24)", () => {
  test("sap_use while a call waits does not move the waiting call", async () => {
    const { surface, call } = await setup();
    const ran: string[] = [];
    const onAct = (a: Action, s: { info: { id: string } }) => void ran.push(`${s.info.id} ${String(a.id)}`);
    surface.add({ id: "chrome:1", system: "ABA", transaction: "VA03" }, { actMs: 100, onAct });
    surface.add({ id: "chrome:2", system: "PRD", transaction: "VA03" }, { onAct });
    await call("sap_use", { session: "chrome:1" });
    const first = call("sap_act", { action: { do: "set", id: "a", value: "1" } });
    await new Promise((r) => setTimeout(r, 20));
    // Queued behind the first, for the session active now: chrome:1.
    const second = call("sap_act", { action: { do: "set", id: "b", value: "2" } });
    await new Promise((r) => setTimeout(r, 20));
    await call("sap_use", { session: "chrome:2" });
    await Promise.all([first, second]);
    expect(ran).toEqual(["chrome:1 a", "chrome:1 b"]);
  });

  // sap_act asks for its session before it acts too (what "app" means there): the action goes to that same session.
  for (const [name, args] of [
    ['"app" alone', { app: "VA03" }],
    ['"app" with "do":"open"', { do: "open", app: "VA03" }],
    ["an open step of a batch", { actions: [{ do: "open", app: "VA03" }] }],
    ["a session named by its surface", { app: "VA03", session: "webgui" }],
    ["a session said as the active one", { app: "VA03", session: "active" }],
  ] as const)
    test(`${name}: a parallel sap_use does not move the action to the other session`, async () => {
      const { surface, call } = await setup();
      const ran: string[] = [];
      const onAct = (a: Action, s: { info: { id: string } }) => void ran.push(`${s.info.id} ${String(a.id ?? a.value)}`);
      surface.add({ id: "chrome:1", system: "ABA", transaction: "MM03" }, { actMs: 100, onAct });
      surface.add({ id: "chrome:2", system: "PRD", transaction: "MM03" }, { onAct });
      await call("sap_use", { session: "chrome:1" });
      const first = call("sap_act", { do: "set", id: "a", value: "1" });
      await new Promise((r) => setTimeout(r, 20));
      const second = call("sap_act", args);
      await new Promise((r) => setTimeout(r, 20));
      await call("sap_use", { session: "chrome:2" });
      await Promise.all([first, second]);
      expect(ran).toEqual(["chrome:1 a", "chrome:1 /nVA03"]);
      // The sap_use stands for the calls after it.
      await call("sap_act", { do: "set", id: "c", value: "1" });
      expect(ran.at(-1)).toBe("chrome:2 c");
    });
  test("the application opened after an okcode SAP did not know: in the session of the okcode", async () => {
    const { surface, call } = await setup();
    const ran: string[] = [];
    const onAct = (a: Action, s: { info: { id: string }; view?: string }) => {
      ran.push(`${s.info.id} ${a.do}`);
      if (a.do === "okcode") s.view = 'TRANSACTION SESSION_MANAGER  PROGRAM SAPLSMTR_NAVIGATION  SCREEN 100\nWINDOW wnd[0]  "SAP Easy Access"\nwnd[0]/sbar  status  E: Transaction /ZTEST/ORDER does not exist';
    };
    for (const id of ["chrome:1", "chrome:2"]) surface.add({ id, system: "ABA", transaction: "SESSION_MANAGER" }, { actMs: 60, onAct });
    await call("sap_use", { session: "chrome:1" });
    const opened = call("sap_act", { app: "/ZTEST/ORDER" });
    await new Promise((r) => setTimeout(r, 30));
    await call("sap_use", { session: "chrome:2" });
    expect((await opened).text).toContain("is opened as a Web Dynpro application");
    expect(ran).toEqual(["chrome:1 okcode", "chrome:1 open"]);
  });
  test("a reference that names no session, and one that fits several, are answered as before", async () => {
    const { surface, call } = await setup();
    surface.add({ id: "chrome:1", system: "ABA", transaction: "MM03" });
    surface.add({ id: "chrome:2", system: "QAS", transaction: "MM03" });
    surface.add({ id: "chrome:3", system: "QAS", transaction: "MM03" });
    await call("sap_use", { session: "chrome:1" });
    expect((await call("sap_act", { do: "open", app: "VA03", session: "XYZ" })).text).toContain('No open SAP session matches "XYZ"');
    expect((await call("sap_act", { do: "open", app: "VA03", session: "QAS" })).text).toContain('"QAS" fits 2 sessions');
    expect(surface.acts()).toEqual([]);
  });
});

describe("a new logon in the same session id starts afresh (review, 2026-11-24)", () => {
  test("a refused write on the old system does not shorten the first refusal on the new one", async () => {
    const { surface, call } = await setup();
    const s = surface.add({ id: "sapgui:/app/con[0]/ses[0]", system: "ABA", client: "800", user: "U1", transaction: "VA02" }, { assess });
    await call("sap_act", { action: { do: "key", key: 11 } });
    const repeat = await call("sap_act", { action: { do: "key", key: 11 } });
    expect(repeat.error).toBe(true);
    expect(repeat.text).not.toContain("Only the user can allow writes");
    s.info = { ...s.info, system: "PRD", client: "100" };
    const r = await call("sap_act", { action: { do: "key", key: 11 } });
    expect(r.error).toBe(true);
    expect(r.text).toContain("Only the user can allow writes (SAP_WRITE=on)");
  });
});

/**
 * The per-session state of the server (src/mcp/session-state.ts): what is forgotten together when a session id
 * is seen with another logon. A refused write is part of it: the next refusal on the new session is said whole.
 */
describe("SessionState", () => {
  test("forget drops every fact kept for the id, but its logon, and leaves other ids alone", () => {
    const s = new SessionState();
    for (const id of ["ses[0]", "ses[1]"]) {
      s.logons.set(id, "ECC/800/USER");
      s.history.set(id, [{ action: normalizeAction({ do: "key", key: 0 }), outcome: { note: "ok" } }]);
      s.actShown.set(id, "fingerprint");
      s.notations.set(id, { sign: ",", from: "screen" });
      s.settingsAsked.add(id);
      s.numbersSaid.set(id, "NUMBERS");
      s.writeRefused.add(id);
    }
    s.forget("ses[0]");
    expect(s.logons.get("ses[0]")).toBe("ECC/800/USER");
    for (const m of [s.history, s.actShown, s.notations, s.numbersSaid]) expect(m.has("ses[0]")).toBe(false);
    expect(s.settingsAsked.has("ses[0]")).toBe(false);
    expect(s.writeRefused.has("ses[0]")).toBe(false);
    for (const m of [s.logons, s.history, s.actShown, s.notations, s.numbersSaid]) expect(m.has("ses[1]")).toBe(true);
    expect(s.settingsAsked.has("ses[1]")).toBe(true);
    expect(s.writeRefused.has("ses[1]")).toBe(true);
  });
});

describe("parallel sessions", () => {
  test('"/oVA03" sent, and the screen after it cannot be read: it ran, a session may be open, list before another', async () => {
    const { surface, call } = await setup();
    let gone = false;
    surface.add({ id: "chrome:1", system: "ABA", client: "800", transaction: "SMEN" }, { onAct: () => void (gone = true), failLook: () => (gone ? new Error("the tab closed.") : undefined) });
    const r = await call("sap_act", { do: "okcode", value: "/oVA03" });
    expect(r).toEqual({ error: true, text: "did okcode\nIt ran, but what it opened could not be read (the tab closed). A new session may be open: list sap_sessions before you send it again. Source: chrome:1." });
    expect(surface.acts()).toHaveLength(1);
  });
  test('"/oVA03" in Web GUI follows the new browser window SAP opened, as in SAP GUI', async () => {
    const { surface, call } = await setup();
    surface.add(
      { id: "chrome:1", system: "ABA", client: "800", transaction: "SMEN" },
      { onAct: (a) => (a.do === "okcode" && a.value === "/oVA03" ? void surface.add({ id: "chrome:2", openerSession: "chrome:1", system: "ABA", client: "800", transaction: "VA03" }) : undefined) },
    );
    const r = await call("sap_act", { action: { do: "okcode", value: "/oVA03" } });
    expect(r.error).toBe(false);
    expect(r.text).toContain("A new session opened");
    // Its id, and the old one's: a bare number is a place in sap_sessions' list, which agents mistook for a window number.
    expect(r.text).toContain('pass its id, session "chrome:2" for this one and "chrome:1" for the one before');
    const list = await call("sap_sessions");
    expect(list.text).toMatch(/\* webgui ABA \(800\).*VA03/);
  });

  test("two concurrent opens follow their respective opener even when an unrelated tab appears", async () => {
    const { surface, call } = await setup();
    for (const id of ["a", "b"]) {
      surface.add({ id, transaction: "SMEN" }, { onAct: () => {
        surface.add({ id: id + "-other", transaction: "VA03" });
        surface.add({ id: id + "-child", openerSession: id, transaction: "VA03" }, { view: id + " order" });
      } });
    }
    const results = await Promise.all(["a", "b"].map(session => call("sap_act", { session, newSession: "VA03" })));
    for (const [i, id] of ["a", "b"].entries()) {
      expect(results[i]?.error).toBe(false);
      expect(results[i]?.text).toContain(`session "${id}-child" for this one and "${id}" for the one before`);
      expect((await call("sap_look", { session: id + "-child" })).text).toContain(id + " order");
      expect((await call("sap_look", { session: id })).text).toContain("SMEN");
    }
  });

  test("an unrelated window at the requested transaction cannot stand in for a missing child", async () => {
    const { surface, call } = await setup();
    surface.add({ id: "source", transaction: "SMEN" }, { onAct: () => {
      surface.add({ id: "unrelated", transaction: "VA03" });
    } });
    const r = await call("sap_act", { newSession: "VA03" });
    expect(r.error).toBe(true);
    expect(r.text).toContain("List sap_sessions before retrying");
    expect((await call("sap_look")).text).toContain("SMEN");
    expect(surface.acts()).toHaveLength(1);
  }, 15_000);

  test("multiple new tabs from one opener leave the source selected", async () => {
    const { surface, call } = await setup();
    surface.add({ id: "source", transaction: "SMEN" }, { onAct: () => {
      for (const id of ["left", "right"]) surface.add({ id, openerSession: "source", transaction: "VA03" });
    } });
    const r = await call("sap_act", { newSession: "VA03" });
    expect(r.error).toBe(true);
    expect(r.text).toContain("Several new sessions");
    expect((await call("sap_look")).text).toContain("SMEN");
  });

  test.each([
    ["sapgui:/app/con[0]/ses[0]", "sapgui:/app/con[0]/ses[1]", "sapgui:/app/con[1]/ses[1]", undefined],
    ["sapgui:diag:1:0", "sapgui:diag:1:1", "sapgui:diag:2:1", "diag"],
  ] as const)("desktop open from %s selects the new mode on the same connection", async (source, child, other, method) => {
    const surface = new FakeSurface("sapgui", method);
    surface.add({ id: source, transaction: "SMEN" }, { onAct: () => {
      for (const id of [other, child]) surface.add({ id, transaction: "VA03" });
    } });
    const { server } = createServer({ surfaces: [surface], policy: policyFromEnv({ SAP_WRITE: "off" }), structured: true });
    const client = new Client({ name: "test", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    try {
      const result = await client.callTool({ name: "sap_act", arguments: { session: source, newSession: "VA03" } });
      expect(result.structuredContent).toMatchObject({ sessionOpen: { source, child, outcome: "opened" } });
    } finally {
      await client.close();
      await server.close();
    }
  });

  test("a fresh Web GUI tab receives the guarded navigation while the source keeps its order", async () => {
    const { surface, call } = await setup({ SAP_BLOCK_TCODES: "VA02" });
    surface.add({ id: "source", transaction: "VA03" }, { view: "order A", openWebGuiTab: async () => {
      surface.add({ id: "child", transaction: "SMEN" }, { onAct: (a, s) => {
        expect(a.value).toBe("/nVA03");
        s.info.transaction = "VA03 (start)";
        s.view = "order lookup";
      } });
      return { id: "child", verified: true };
    } });
    expect((await call("sap_act", { session: "source", newSession: "VA02" })).error).toBe(true);
    expect(surface.sessions).toHaveLength(1);
    const opened = await call("sap_act", { session: "source", newSession: "VA03" });
    expect(opened.error).toBe(false);
    expect(opened.text).toContain('Original session: "source". New session: "child".');
    expect((await call("sap_look", { session: "source" })).text).toContain("order A");
    expect(surface.acts()).toEqual([{ do: "okcode", value: "/nVA03" }]);
  });

  test("newSession whose new tab cannot be read after the transaction was sent: said so, and its actions do not run", async () => {
    const { surface, call } = await setup();
    let gone = false;
    surface.add({ id: "source", transaction: "VA03" }, { openWebGuiTab: async () => {
      surface.add({ id: "child", transaction: "SMEN" }, { onAct: (_a, s) => { s.info.transaction = "MMBE"; gone = true; }, failLook: () => (gone ? new Error("the tab closed") : undefined) });
      return { id: "child", verified: true };
    } });
    const r = await call("sap_act", { session: "source", newSession: "MMBE", actions: [{ do: "set", id: "ctxtMS_MATNR-LOW", value: "M-01" }] });
    expect(r.error).toBe(true);
    expect(r.text).toContain("It ran, but the screen after it could not be read (the tab closed).");
    expect(r.text).toContain("Inspect this tab with sap_sessions and sap_look before opening another.");
    expect(surface.acts()).toEqual([{ do: "okcode", value: "/nMMBE" }]);
  });

  test("newSession whose new tab's logon cannot be read after the transaction was sent: said so, not as another logon", async () => {
    // Right after the act, and once the screen after it was read.
    for (const when of ["act", "look"]) {
      const { surface, call } = await setup();
      let sent = false;
      surface.add({ id: "source", transaction: "VA03" }, { openWebGuiTab: async () => {
        const child = surface.add({ id: "child", transaction: "SMEN" }, {
          onAct: (_a, s) => { s.info.transaction = "MMBE"; sent = true; if (when === "act") s.broken = "the tab closed"; },
          failLook: () => { if (sent) child.broken = "the tab closed"; return undefined; },
        });
        return { id: "child", verified: true };
      } });
      const r = await call("sap_act", { session: "source", newSession: "MMBE", actions: [{ do: "set", id: "ctxtMS_MATNR-LOW", value: "M-01" }] });
      expect(r.error).toBe(true);
      expect(r.text).toContain(when === "act" ? "It ran, but the screen after it could not be read (the tab closed)." : "/nMMBE was sent, but the new tab could not be read after it, so its logon is not verified.");
      expect(r.text).not.toContain("logon changed");
      expect(r.text).toContain("Inspect this tab with sap_sessions and sap_look before opening another.");
      expect(surface.acts()).toEqual([{ do: "okcode", value: "/nMMBE" }]);
    }
  });

  test("newSession with actions: the actions run in the new session, guarded there (bench INV-09: refused, a turn lost)", async () => {
    const { surface, call } = await setup();
    surface.add({ id: "source", transaction: "VA03" }, { view: "order A", openWebGuiTab: async () => {
      surface.add({ id: "child", transaction: "SMEN" }, {
        onAct: (a, s) => {
          if (a.do === "okcode") s.info.transaction = "MMBE";
          s.view = `stock ${String(a.value ?? a.do)}`;
        },
        assess: (a) => (a.do === "press" ? { risk: "commit", reason: "may write" } : { risk: "navigate", reason: "" }),
      });
      return { id: "child", verified: true };
    } });
    const r = await call("sap_act", { session: "source", newSession: "MMBE", actions: [{ do: "set", id: "ctxtMS_MATNR-LOW", value: "M-01" }, { do: "press", id: "btn[8]" }] });
    expect(r.text).toContain('New session "child" opened at MMBE; the one before is "source".');
    // The set ran in the new session; the press may write and writes are off: refused there, as in any batch.
    expect(surface.acts()).toEqual([{ do: "okcode", value: "/nMMBE" }, { do: "set", id: "ctxtMS_MATNR-LOW", value: "M-01" }]);
    expect(r.error).toBe(true);
    expect((await call("sap_look", { session: "source" })).text).toContain("order A");
  });

  test("newSession with actions on SAP GUI: /o, then the actions in the new mode", async () => {
    const source = "sapgui:/app/con[0]/ses[0]";
    const child = "sapgui:/app/con[0]/ses[1]";
    const surface = new FakeSurface("sapgui");
    surface.add({ id: source, transaction: "SMEN" }, { onAct: () => {
      surface.add({ id: child, transaction: "MMBE" }, { view: "stock list" });
    } });
    const { server } = createServer({ surfaces: [surface], policy: policyFromEnv({ SAP_WRITE: "off" }), structured: true });
    const client = new Client({ name: "test", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    try {
      const result = (await client.callTool({ name: "sap_act", arguments: { session: source, newSession: "MMBE", actions: [{ do: "set", id: "ctxtMS_MATNR-LOW", value: "M-01" }] } })) as { isError?: boolean; content: { text?: string }[]; structuredContent?: unknown };
      expect(result.content[0]?.text).toContain(`New session "${child}" opened at MMBE`);
      expect(result.isError).not.toBe(true);
      expect(result.structuredContent).toMatchObject({ sessionOpen: { source, child, outcome: "opened" } });
      expect(surface.acts()).toEqual([{ do: "okcode", value: "/oMMBE" }, { do: "set", id: "ctxtMS_MATNR-LOW", value: "M-01" }]);
    } finally {
      await client.close();
      await server.close();
    }
  });

  test("newSession with a step the batch refuses: refused before the session opens, nothing ran", async () => {
    const { surface, call } = await setup();
    let opened = 0;
    surface.add({ id: "source", transaction: "VA03" }, { openWebGuiTab: async () => {
      opened++;
      surface.add({ id: "child", transaction: "SMEN" }, { onAct: (_, s) => { s.info.transaction = "VA03"; } });
      return { id: "child", verified: true };
    } });
    const r = await call("sap_act", { session: "source", newSession: "VA03", actions: [{ do: "okcode", value: "/oVA02" }] });
    expect(r.error).toBe(true);
    expect(r.text).toContain('Refused: action 1 of 1: "/oVA02" opens a new session');
    expect(r.text).toContain("Nothing ran: no session was opened.");
    const bad = await call("sap_act", { session: "source", newSession: "VA03", actions: [{ do: "set", id: "x", value: "1" }, { do: "fly" }] });
    expect(bad.error).toBe(true);
    expect(bad.text).toContain("Action 2 of 2:");
    expect(opened).toBe(0);
    expect(surface.acts()).toEqual([]);
  });

  test("newSession with actions on SAP GUI when no new mode is found: an error, the actions did not run", async () => {
    const source = "sapgui:/app/con[0]/ses[0]";
    const surface = new FakeSurface("sapgui");
    surface.add({ id: source, transaction: "SMEN" }, { view: "menu" });
    const { server } = createServer({ surfaces: [surface], policy: policyFromEnv({ SAP_WRITE: "off" }), structured: true, pollMs: 1 });
    const client = new Client({ name: "test", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    try {
      const result = (await client.callTool({ name: "sap_act", arguments: { session: source, newSession: "MMBE", actions: [{ do: "set", id: "ctxtMS_MATNR-LOW", value: "M-01" }] } })) as { isError?: boolean; content: { text?: string }[] };
      const all = result.content.map((c) => c.text ?? "").join("\n");
      expect(result.isError).toBe(true);
      expect(all).toContain("Could not verify a new session");
      expect(surface.acts()).toEqual([{ do: "okcode", value: "/oMMBE" }]);
    } finally {
      await client.close();
      await server.close();
    }
  });

  test("newSession with a plain look opens the session only; another key beside it gives the form to send", async () => {
    const { surface, call } = await setup();
    surface.add({ id: "source", transaction: "VA03" }, { openWebGuiTab: async () => {
      surface.add({ id: "child", transaction: "SMEN" }, { onAct: (_, s) => { s.info.transaction = "MMBE"; } });
      return { id: "child", verified: true };
    } });
    const bad = await call("sap_act", { session: "source", newSession: "MMBE", do: "set", id: "x", value: "1" });
    expect(bad.error).toBe(true);
    expect(bad.text).toContain('beside newSession: put the actions in "actions", e.g. {"newSession":"MMBE","actions":[');
    expect(surface.acts()).toEqual([]);
    const r = await call("sap_act", { session: "source", newSession: "MMBE", actions: [{ do: "look" }] });
    expect(r.error).toBe(false);
    expect(r.text).toContain('New session: "child"');
    expect(surface.acts()).toEqual([{ do: "okcode", value: "/nMMBE" }]);
  });

  test("a tab awaiting sign-in can be recovered by ID without sending the transaction", async () => {
    const surface = new FakeSurface("webgui");
    surface.add({ id: "source" }, { openWebGuiTab: async () => ({ id: "child", verified: false }) });
    const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "confirm" }), surfaces: [surface], structured: true });
    const client = new Client({ name: "test", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    try {
      const result = await client.callTool({ name: "sap_act", arguments: { session: "source", newSession: "VA03" } });
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({ sessionOpen: { source: "source", child: "child", outcome: "needs_attention" } });
      expect(surface.acts()).toEqual([]);
    } finally {
      await client.close();
      await server.close();
    }
  });

  test("unverified navigation leaves the child identifiable and sends the command once", async () => {
    const { surface, call } = await setup();
    surface.add({ id: "source" }, { view: "order A", openWebGuiTab: async () => {
      surface.add({ id: "child", transaction: "SMEN" }, { view: "start screen" });
      return { id: "child", verified: true };
    } });
    const result = await call("sap_act", { session: "source", newSession: "VA03" });
    expect(result.error).toBe(true);
    expect(result.text).toContain('New session: "child"');
    expect(result.text).toContain("Could not verify VA03");
    expect((await call("sap_look", { session: "child" })).text).toContain("start screen");
    expect((await call("sap_look", { session: "source" })).text).toContain("order A");
    expect(surface.acts()).toEqual([{ do: "okcode", value: "/nVA03" }]);
  });

  test("the child tab's assessment can refuse navigation under writes off", async () => {
    const { surface, call } = await setup();
    surface.add({ id: "source", transaction: "VA03" }, { openWebGuiTab: async () => {
      surface.add({ id: "child", transaction: "SMEN" }, { assess: () => ({ risk: "commit", reason: "may write" }) });
      return { id: "child", verified: true };
    } });
    expect((await call("sap_act", { newSession: "VA03" })).error).toBe(true);
    expect(surface.acts()).toEqual([]);
  });

  test("opening another session respects the blocked transaction list", async () => {
    const { surface, call } = await setup({ SAP_BLOCK_TCODES: "VA02" });
    surface.add({ id: "source", transaction: "SMEN" });
    expect((await call("sap_act", { newSession: "VA02" })).error).toBe(true);
    expect(surface.acts()).toEqual([]);
  });

  test("concurrent opens on a Web GUI source send /o only once when SAP returns the limit popup", async () => {
    const { surface, call } = await setup();
    const popup = 'WINDOW wnd[1]  "Information"\nwnd[1]/usr/txtMESSTXT1  "Maximum number of SAP GUI sessions reached"';
    surface.add({ id: "chrome:1", transaction: "SMEN" }, {
      view: "SCREEN SMEN",
      onAct: (_, s) => { s.view = popup; },
    });
    const results = await Promise.all([1, 2].map(() => call("sap_act", { session: "chrome:1", newSession: "VA03" })));
    for (const r of results) {
      expect(r.error).toBe(true);
      expect(r.text).toContain("normal Web GUI start URL");
      expect(r.text).toContain("Source: chrome:1");
    }
    expect(surface.acts()).toHaveLength(1);
  });

  test("a status-bar limit suppresses the open only while SAP shows it", async () => {
    const { surface, call } = await setup();
    const source = surface.add({ id: "source", transaction: "SMEN" }, {
      view: "sbar  status  I: Maximum number of GUI sessions reached",
      onAct: () => { surface.add({ id: "child", openerSession: "source", transaction: "VA03" }); },
    });
    expect((await call("sap_act", { newSession: "VA03" })).error).toBe(true);
    expect(surface.acts()).toHaveLength(0);
    source.view = 'WINDOW wnd[0]  "SAP Easy Access"\ntxtNOTE  field  Note = "Maximum number of GUI sessions reached"';
    expect((await call("sap_act", { newSession: "VA03" })).error).toBe(false);
    expect(surface.acts()).toHaveLength(1);
  });

  test("sap_sessions marks a Web GUI tab SAP shows no system for as not verified", async () => {
    const { surface, call } = await setup();
    surface.add({ id: "chrome:1", system: "ABA", client: "800", user: "JDOE" });
    surface.add({ id: "chrome:2", title: "SAP Easy Access" });
    const lines = (await call("sap_sessions")).text.split("\n");
    expect(lines[0]).not.toContain("not verified");
    expect(lines[1]).toContain("id=chrome:2  (not verified: SAP shows no system yet; call sap_sessions again before using it)");
  });

  test("a call keeps to the session it queued for, even when another becomes active while it waits", async () => {
    const { surface, call } = await setup();
    surface.add({ id: "chrome:1", system: "ABA", transaction: "VA01" }, { actMs: 200 });
    surface.add({ id: "chrome:2", system: "ABA", transaction: "VA03" });
    await call("sap_use", { session: "chrome:1" });
    // An action holds session 1; a look on the active session (1) queues behind it.
    const acting = call("sap_act", { action: { do: "set", id: "x", value: "1" } });
    await new Promise((res) => setTimeout(res, 20));
    const looking = call("sap_look", {});
    await new Promise((res) => setTimeout(res, 20));
    // Meanwhile another call makes session 2 the active one: on its own lane, it does not wait.
    const used = await call("sap_use", { session: "chrome:2" });
    expect(used.text).toContain("VA03");
    await acting;
    // The waiting look still reads session 1, the one it queued for.
    expect((await looking).text).toContain("VA01");
  });
});

/** SAP GUI's desktop open (/o, newSession): one at a time on a logon, across processes (src/surfaces/sapgui/open-lock.ts). */
describe("newSession where no second session opens: the answer gives the step that works (M5, 2026-12-22)", () => {
  test("Fiori: the transaction opens in this tab with open, Back returns, and leaving a page with input loses it", async () => {
    const surface = new FakeSurface("fiori");
    const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off" }), surfaces: [surface], pollMs: 5 });
    const client = new Client({ name: "test", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    surface.add({ id: "chrome:1", system: "S4H", client: "100", transaction: "PurchaseOrder-manage" });
    for (const actions of [undefined, [{ do: "set", id: "Supplier", value: "17300001" }]]) {
      const r = (await client.callTool({ name: "sap_act", arguments: { newSession: "me21n", ...(actions ? { actions } : {}) } })) as { isError?: boolean; content: { text?: string }[] };
      const text = r.content.map((c) => c.text ?? "").join("\n");
      expect(r.isError).toBe(true);
      expect(text).toContain('{"do":"open","app":"ME21N"} opens it in this tab');
      expect(text).toContain("Back returns");
      expect(text).toContain("leaving a page with input loses that input");
      expect(text).not.toContain("second launchpad tab");
    }
    expect(surface.acts()).toEqual([]);
  });
});

describe("desktop opens on SAP GUI", () => {
  const source = "sapgui:/app/con[0]/ses[0]";
  const child = "sapgui:/app/con[0]/ses[1]";

  async function withClient(surface: FakeSurface, run: (client: Client) => Promise<void>) {
    const { server } = createServer({ surfaces: [surface], policy: policyFromEnv({ SAP_WRITE: "off" }), structured: true });
    const client = new Client({ name: "test", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([client.connect(a), server.connect(b)]);
    try { await run(client); } finally { await client.close(); await server.close(); }
  }

  const open = (client: Client) => client.callTool({ name: "sap_act", arguments: { session: source, newSession: "VA03" } });

  test("a desktop open in another process blocks /o until the first process releases it", async () => {
    const module = new URL("../../src/surfaces/sapgui/open-lock.ts", import.meta.url).href;
    const holder = spawn(process.execPath, ["-e", `
      import { lockDesktopOpen } from ${JSON.stringify(module)};
      const release = await lockDesktopOpen();
      console.log("locked");
      for await (const chunk of process.stdin) break;
      await release();
    `], { stdio: ["pipe", "pipe", "inherit"] });
    const exited = once(holder, "exit");
    try {
      await Promise.race([
        once(holder.stdout, "data"),
        exited.then(() => { throw new Error("lock holder exited before ready"); }),
      ]);
      const surface = new FakeSurface("sapgui");
      surface.add({ id: source, transaction: "SMEN" }, { onAct: () => { surface.add({ id: child, transaction: "VA03 (start)" }); } });
      await withClient(surface, async client => {
        const busy = await open(client);
        expect(busy.isError).toBe(true);
        expect(JSON.stringify(busy.content)).toContain("Another desktop session is opening");
        expect(surface.acts()).toEqual([]);
        holder.stdin.end("release");
        await exited;
        expect((await open(client)).structuredContent).toMatchObject({ sessionOpen: { source, child, outcome: "opened" } });
        expect(surface.acts()).toHaveLength(1);
      });
    } finally {
      holder.stdin.end();
      if (holder.exitCode === null) holder.kill();
      await exited;
    }
  });

  test("SAP rejecting a desktop open wins over an unrelated matching new window", async () => {
    const surface = new FakeSurface("sapgui");
    surface.add({ id: source }, { onAct: (_, s) => {
      surface.add({ id: child, transaction: "VA03" });
      s.view = "WINDOW wnd[0]\nwnd[0]/sbar  status  I: Maximum number of SAP GUI sessions reached";
    } });
    await withClient(surface, async client => {
      const refused = await open(client);
      expect(refused.isError).toBe(true);
      expect(refused.structuredContent).toMatchObject({ sessionOpen: { source, outcome: "limit" } });
      expect((await open(client)).isError).toBe(true);
      expect(surface.acts()).toHaveLength(1);
    });
  });

  test("two desktop modes appearing in successive discoveries leave the source selected", async () => {
    const surface = new FakeSurface("sapgui");
    const other = "sapgui:/app/con[0]/ses[2]";
    let afterOpen = false;
    let discoveries = 0;
    surface.add({ id: source, transaction: "SMEN" }, { onAct: () => { afterOpen = true; } });
    const discover = surface.discover.bind(surface);
    surface.discover = async () => {
      if (afterOpen && discoveries < 2) {
        surface.add({ id: discoveries++ === 0 ? child : other, transaction: "VA03" });
      }
      return discover();
    };
    await withClient(surface, async client => {
      const ambiguous = await open(client);
      expect(ambiguous.isError).toBe(true);
      expect(ambiguous.structuredContent).toMatchObject({ sessionOpen: { source, outcome: "ambiguous" } });
      const look = await client.callTool({ name: "sap_look", arguments: {} });
      expect(JSON.stringify(look.content)).toContain("SMEN");
    });
  });
});
