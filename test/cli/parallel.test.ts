/**
 * CLI calls at the same time (SAP-25): two terminals, or an agent's parallel calls, on one daemon. Calls on different
 * browser sessions overlap; calls on one session, and on every SAP GUI session (scripting or DIAG: one keyboard, one
 * mouse), take turns in the order they came; a call that names no session finds it after the calls before it. SAP and
 * Chrome are faked (FakeSurface, the fake SAP GUI host).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { type AgentContext, agentCommand } from "../../src/cli/agent.js";
import { type Daemon, daemonAddress, type Env, startDaemon } from "../../src/cli/daemon.js";
import type { Action, Assessment, Driver, SessionInfo, Surface } from "../../src/core/types.js";
import type { Transport } from "../../src/surfaces/sapgui/facts.js";
import { policyFromEnv } from "../../src/guard/guard.js";
import { sapguiSurface } from "../../src/surfaces/sapgui/index.js";
import { createServer } from "../../src/mcp/server.js";
import { FakeSurface } from "../helpers/fakes.js";
import { fakeHost } from "../surfaces/sapgui/fixtures.js";
import { AGENT_META } from "../../src/mcp/options.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A synthetic screen per session (no SAP data): the first line says which session answered. */
const screen = (n: number) => `TRANSACTION ZT0${n}  PROGRAM ZPROG  SCREEN 100  SYSTEM XYZ (100)\n'WINDOW wnd[0]  "Synthetic ${n}"\nokcd  command-field\nsbar  status  S: Ready ${n}`;

/** Save (key 11) commits; everything else navigates. */
const assess = (a: Action): Assessment => (a.do === "key" && a.key === 11 ? { risk: "commit", reason: "key 11: Save" } : { risk: "navigate", reason: a.do });

/**
 * What the drivers of a surface did, in order, by session: "<id> look", "<id> act" when a call starts on the driver,
 * "<id> end" when it is over. `ms`: how long each look and act takes on a session.
 */
function timeline(surface: FakeSurface, ms: Record<string, number>, events: string[] = []): string[] {
  const open = surface.open.bind(surface);
  surface.open = async (info: SessionInfo): Promise<Driver> => {
    const d = await open(info);
    const slow = <T>(what: string, f: () => Promise<T>) => async () => {
      events.push(`${info.id} ${what}`);
      await sleep(ms[info.id] ?? 0);
      events.push(`${info.id} end`);
      return f();
    };
    const look = d.look.bind(d);
    const act = d.act.bind(d);
    d.look = (o) => slow("look", () => look(o))();
    d.act = (a) => slow("act", () => act(a))();
    return d;
  };
  return events;
}

/** The sessions in the order their events came: "a a b b" -> ["a", "b"]; "a b a b" -> ["a", "b", "a", "b"]. */
const turns = (events: string[]) => events.map((e) => e.split(" ")[0]).filter((s, i, all) => s !== all[i - 1]);

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

function setup(o: { env?: Env; surfaces?: Surface[] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "sapruns-"));
  const web = new FakeSurface("webgui");
  const surfaces = o.surfaces ?? [web];
  const daemons: Daemon[] = [];
  const base: Env = { SAP_CLI_STATE_DIR: join(dir, "state"), SAP_RECORD_DIR: join(dir, "tests"), ...o.env };
  cleanups.push(async () => {
    for (const d of daemons) await d.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  });
  const call = async (argv: string[], more: Env = {}) => {
    const out: string[] = [];
    const err: string[] = [];
    const ctx: AgentContext = {
      env: { ...base, ...more },
      cwd: dir,
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      start: async (address, c) => {
        try {
          daemons.push(await startDaemon({ address, env: c.env, cwd: c.cwd, surfaces, idleMs: 60_000 }));
        } catch (e) {
          // Two first calls at once: one daemon listens, the other call uses it (as `daemon run` does).
          if ((e as NodeJS.ErrnoException).code !== "EADDRINUSE") throw e;
        }
      },
      startTimeoutMs: 2000,
    };
    const code = await agentCommand(argv, ctx);
    return { code, out: out.join("\n"), err: err.join("\n") };
  };
  return { dir, web, daemons, call, base };
}

describe("calls at the same time", () => {
  test("two browser sessions overlap slow reads and actions; calls on one session run one after the other", async () => {
    const { web, call: a, daemons } = setup();
    const b = a;
    web.add({ id: "chrome:1", system: "XYZ" }, { view: screen(1) });
    web.add({ id: "chrome:2", system: "XYZ" }, { view: screen(2) });
    const events = timeline(web, { "chrome:1": 250, "chrome:2": 250 });
    await a(["sessions"]);
    // Two sessions: both reads are under way before either ends.
    const [la, lb] = await Promise.all([a(["look", "--session", "chrome:1"]), b(["look", "--session", "chrome:2"])]);
    expect([la.code, lb.code]).toEqual([0, 0]);
    expect(la.out).toContain("ZT01");
    expect(lb.out).toContain("ZT02");
    expect(events.slice(0, 2).sort()).toEqual(["chrome:1 look", "chrome:2 look"]);
    // Actions too.
    events.length = 0;
    const acts = await Promise.all([a(["act", "key", "0", "--session", "chrome:1"]), b(["act", "key", "0", "--session", "chrome:2"])]);
    expect(acts.map((r) => r.code)).toEqual([0, 0]);
    // (sap_act reads the screen before it acts.)
    expect(events.slice(0, 2).map((e) => e.split(" ")[0]).sort()).toEqual(["chrome:1", "chrome:2"]);
    expect(events.slice(0, 2).some((e) => e.endsWith(" end"))).toBe(false);
    expect(events.filter((e) => e.endsWith(" act"))).toHaveLength(2);
    // One session: the second call starts when the first has answered, and they run in the order they came.
    events.length = 0;
    const first = a(["act", "key", "0", "--session", "chrome:1"]);
    await sleep(30);
    const second = a(["act", "key", "3", "--session", "chrome:1"]);
    expect((await Promise.all([first, second])).map((r) => r.code)).toEqual([0, 0]);
    expect(web.acts().slice(-2)).toEqual([{ do: "key", key: 0 }, { do: "key", key: 3 }]);
    // Never two driver calls at once on the session: each start is followed by its end.
    expect(events.every((e, i) => e.endsWith(" end") === (i % 2 === 1))).toBe(true);
    expect(daemons).toHaveLength(1);
  });

  test("SAP GUI sessions take turns, by scripting and by DIAG alike: one keyboard and mouse; a browser session goes on meanwhile", async () => {
    // The scripting surface over the fake host: each request it gets, by session, with the time a screen read takes.
    const { host } = fakeHost();
    const events: string[] = [];
    const slowHost: Transport = {
      async request<T>(op: string, params: Record<string, unknown> = {}): Promise<T> {
        const id = params.session ? `sapgui:${String(params.session)}` : "";
        if (!id || op === "info") return host.request<T>(op, params);
        events.push(`${id} ${op}`);
        await sleep(op === "screen" ? 150 : 0);
        events.push(`${id} end`);
        return host.request<T>(op, params);
      },
      close() {},
    };
    const scripting = sapguiSurface({}, { platform: "win32", transport: slowHost });
    const diag = new FakeSurface("sapgui", "diag");
    diag.add({ id: "diag:1", system: "XYZ", client: "100", where: "SAP GUI XYZ (DIAG)" }, { view: screen(3) });
    timeline(diag, { "diag:1": 200 }, events);
    const web = new FakeSurface("webgui");
    web.add({ id: "chrome:1", system: "XYZ" }, { view: screen(1) });
    timeline(web, { "chrome:1": 200 }, events);
    const { call } = setup({ surfaces: [scripting, diag, web] });
    expect((await call(["sessions"])).code).toBe(0);
    events.length = 0;
    const s1 = "sapgui:/app/con[0]/ses[0]";
    const [ra, rb, rc] = await Promise.all([call(["look", "--print", "--session", s1]), call(["look", "--print", "--session", "diag:1"]), call(["look", "--session", "chrome:1"])]);
    expect([ra.code, rb.code, rc.code]).toEqual([0, 0, 0]);
    // The one that came second says why it waited.
    expect([ra.out, rb.out].filter((o) => o.includes("for a call on another SAP GUI session: SAP GUI sessions share one keyboard and mouse"))).toHaveLength(1);
    const desktop = events.filter((e) => !e.startsWith("chrome:"));
    // The scripting session's requests and the DIAG session's reads never interleave: one, then the other.
    expect(turns(desktop)).toHaveLength(2);
    expect(new Set(turns(desktop))).toEqual(new Set([s1, "diag:1"]));
    // The browser session's read ran while a SAP GUI session had the desktop.
    const webStart = events.indexOf("chrome:1 look");
    const webEnd = events.indexOf("chrome:1 end");
    expect(events.slice(webStart, webEnd).some((e) => !e.startsWith("chrome:"))).toBe(true);
  });
});

describe("the session a call works in", () => {
  test("a call that names no session finds it after the calls before it: a use still waiting for its session moves it", async () => {
    const { web, call } = setup();
    web.add({ id: "chrome:1", system: "XYZ" }, { view: screen(1) });
    web.add({ id: "chrome:2", system: "XYZ" }, { view: screen(2) });
    const events = timeline(web, { "chrome:2": 500 });
    expect((await call(["use", "1"])).code).toBe(0);
    events.length = 0;
    const act = call(["act", "key", "0", "--session", "2"]);
    await sleep(50);
    // The use waits for the act on session 2; the look after it names no session.
    const use = call(["use", "2"]);
    await sleep(50);
    const look = await call(["look", "--print"]);
    expect(look.code).toBe(0);
    expect(look.out).toContain("ZT02");
    expect((await act).code).toBe(0);
    expect((await use).code).toBe(0);
    expect(events.some((e) => e.startsWith("chrome:1"))).toBe(false);
  });

  test("a call that names its session by id or list number does not wait for a call on another session", async () => {
    const { web, call } = setup();
    web.add({ id: "chrome:1", system: "XYZ" }, { view: screen(1), actMs: 600 });
    web.add({ id: "chrome:2", system: "XYZ" }, { view: screen(2) });
    expect((await call(["use", "1"])).code).toBe(0);
    let done = false;
    const slow = call(["act", "key", "0"]).then((r) => ((done = true), r));
    await sleep(60);
    // While the act runs on session 1: a use and looks on session 2 answer, and the act stays on session 1.
    expect((await call(["use", "2"])).code).toBe(0);
    expect((await call(["look", "--print", "--session", "chrome:2"])).out).toContain("ZT02");
    expect(done).toBe(false);
    expect((await slow).code).toBe(0);
    expect(web.log.filter((l) => l.op === "act-end")).toHaveLength(1);
    // The next call that names no session goes to session 2.
    expect((await call(["look", "--print"])).out).toContain("ZT02");
  });
});

describe("recording and stopping while calls run", () => {
  test("a note or a stop sent while an action runs on the recorded session comes after it; an action on another session meanwhile is not recorded", async () => {
    const { web, call, dir } = setup();
    web.add({ id: "chrome:1", system: "XYZ", transaction: "ZT01" }, { view: screen(1), actMs: 300 });
    web.add({ id: "chrome:2", system: "XYZ", transaction: "ZT02" }, { view: screen(2), actMs: 300 });
    expect((await call(["record", "start", "mine", "--session", "chrome:1"])).code).toBe(0);
    const acts = [call(["act", "key", "0", "--session", "chrome:1"]), call(["act", "key", "3", "--session", "chrome:2"])];
    await sleep(60);
    const note = call(["record", "note", "after the key"]);
    await sleep(20);
    const stop = await call(["record", "stop"]);
    expect((await note).code).toBe(0);
    expect(stop.code).toBe(0);
    expect((await Promise.all(acts)).map((r) => r.code)).toEqual([0, 0]);
    const saved = JSON.parse(readFileSync(join(dir, "tests", "mine.saptest.json"), "utf8")) as { steps: { action?: Action; note?: string }[] };
    expect(saved.steps.filter((s) => s.action).map((s) => [s.action?.do, s.action?.key, s.note])).toEqual([["key", 0, "after the key"]]);
  });

  test("daemon stop while calls run on two sessions: both finish first, then a recording still on is saved as incomplete", async () => {
    const { web, call: a, daemons, dir } = setup();
    const b = a;
    web.add({ id: "chrome:1", system: "XYZ", transaction: "ZT01" }, { view: screen(1), actMs: 300 });
    web.add({ id: "chrome:2", system: "XYZ", transaction: "ZT02" }, { view: screen(2), actMs: 300 });
    expect((await a(["record", "start", "open", "--session", "chrome:1"])).code).toBe(0);
    const inFlight = [a(["act", "key", "0", "--session", "chrome:1"]), b(["act", "key", "0", "--session", "chrome:2"])];
    await sleep(80);
    // It says the calls still run, and that they answer (M5 P7: "stopped" came at once, the answers 8-34 s later).
    expect((await b(["daemon", "stop"])).out).toBe("sap-ui-automation daemon stopping: 2 calls still run; they finish and answer first.");
    await daemons[0]!.closed;
    await Promise.allSettled(inFlight);
    // Both actions ran to their end before the daemon closed: SAP is not left halfway.
    expect(web.log.filter((l) => l.op === "act-end")).toHaveLength(2);
    const file = join(dir, "tests", "open.saptest.json");
    expect(existsSync(file)).toBe(true);
    expect((JSON.parse(readFileSync(file, "utf8")) as { recorded: { incomplete?: boolean } }).recorded.incomplete).toBe(true);
  });
});

describe("the guard holds for calls at the same time", () => {
  test("SAP_WRITE=off: a write is refused while a step on another session runs at the same time; with writes on, both run", async () => {
    for (const write of ["off", "on"] as const) {
      const { web, call } = setup({ env: { SAP_WRITE: write } });
      web.add({ id: "chrome:1", system: "XYZ" }, { view: screen(1), assess, actMs: 100 });
      web.add({ id: "chrome:2", system: "XYZ" }, { view: screen(2), assess, actMs: 100 });
      const [save, nav] = await Promise.all([call(["act", "key", "11", "--session", "chrome:1"]), call(["act", "key", "0", "--session", "chrome:2"])]);
      expect(nav.code).toBe(0);
      if (write === "off") {
        expect(save.code).toBe(1);
        expect(web.acts()).toEqual([{ do: "key", key: 0 }]);
      } else {
        expect(save.code).toBe(0);
        expect(web.acts()).toContainEqual({ do: "key", key: 11 });
        expect(web.acts()).toHaveLength(2);
      }
      for (const c of cleanups.splice(0).reverse()) await c();
    }
  });
});

describe("pick while calls run", () => {
  test("a pick takes its turn after an action on its session and reads the screen after it; a pick on another session does not wait", async () => {
    const { web, call } = setup();
    const field = (n: number, v: string) => `TRANSACTION ZT0${n}  PROGRAM ZPROG  SCREEN 100  SYSTEM XYZ (100)\nctxtZHDR-REF  field  Reference = "${v}"  (edit)\nsbar  status  S: Ready`;
    const after = (_a: Action, s: { view?: string; fullView?: string }) => void (s.view = s.fullView = field(1, "after"));
    web.add({ id: "chrome:1", system: "XYZ" }, { view: field(1, "before"), fullView: field(1, "before"), focus: "ctxtZHDR-REF", actMs: 400, onAct: after });
    web.add({ id: "chrome:2", system: "XYZ" }, { view: field(2, "two"), fullView: field(2, "two"), focus: "ctxtZHDR-REF" });
    await call(["sessions"]);
    let acted = false;
    const act = call(["act", "key", "0", "--session", "chrome:1"]).then((r) => ((acted = true), r));
    await sleep(80);
    // Session 2: answered while the action on session 1 still runs.
    const other = await call(["pick", "--session", "chrome:2"]);
    expect(other.code).toBe(0);
    expect(other.out).toContain('"two"');
    expect(acted).toBe(false);
    // Session 1: after the action, on the screen it left.
    const mine = await call(["pick", "--session", "chrome:1"]);
    expect(acted).toBe(true);
    expect(mine.code).toBe(0);
    expect(mine.out).toContain('"after"');
    expect((await act).code).toBe(0);
  });
});

/** The commands of one agent: each runs with SAP_CLI_AGENT=<name>, as from an agent started with it. */
const agent = (call: (argv: string[], more?: Env) => Promise<{ code: number; out: string; err: string }>, name: string) => (argv: string[]) => call(argv, { SAP_CLI_AGENT: name });

/** A screen with a field, for pick: the first line says which session answered. */
const fieldScreen = (n: number) => `TRANSACTION ZT0${n}  PROGRAM ZPROG  SCREEN 100  SYSTEM XYZ (100)\nctxtZHDR-REF  field  Reference = "s${n}"  (edit)\nsbar  status  S: Ready ${n}`;

/** The line sessions marks as the active one. */
const marked = (out: string) => out.split("\n").find((l) => /^\d+\. \* /.test(l)) ?? "";

describe("an active session per agent (SAP_CLI_AGENT, SAP-244)", () => {
  test("two agents in one directory use their own sessions; their bare commands at the same time answer from them; the shared active session stays", async () => {
    const { web, call } = setup();
    const did: string[] = [];
    for (const n of [1, 2, 3])
      web.add({ id: `chrome:${n}`, system: "XYZ" }, { view: fieldScreen(n), fullView: fieldScreen(n), focus: "ctxtZHDR-REF", onAct: (x) => void did.push(`chrome:${n} ${String(x.key)}`) });
    const events = timeline(web, { "chrome:1": 250, "chrome:2": 250 });
    const a = agent(call, "a");
    const b = agent(call, "b");
    // The shared active session (commands without SAP_CLI_AGENT): the third.
    expect((await call(["use", "3"])).code).toBe(0);
    expect((await a(["use", "chrome:1"])).code).toBe(0);
    expect((await b(["use", "chrome:2"])).code).toBe(0);
    events.length = 0;
    const [la, lb] = await Promise.all([a(["look", "--print"]), b(["look", "--print"])]);
    expect([la.code, lb.code]).toEqual([0, 0]);
    expect(la.out).toContain("ZT01");
    expect(lb.out).toContain("ZT02");
    // Both reads under way before either ends: neither waited for the other.
    expect(events.slice(0, 2).sort()).toEqual(["chrome:1 look", "chrome:2 look"]);
    // Bare actions: each on its agent's session.
    const acts = await Promise.all([a(["act", "key", "0"]), b(["act", "key", "3"])]);
    expect(acts.map((r) => r.code)).toEqual([0, 0]);
    expect(did.sort()).toEqual(["chrome:1 0", "chrome:2 3"]);
    // A draft from what ran (record code, no recording on): the agent's session's actions.
    expect((await a(["record", "code", "--print"])).out).toContain("await sap.key(0);");
    expect((await b(["record", "code", "--print"])).out).toContain("await sap.key(3);");
    // A bare pick reads the agent's session.
    expect((await a(["pick"])).out).toContain('"s1"');
    expect((await b(["pick"])).out).toContain('"s2"');
    // Each agent's sessions list marks its own active session; a command without SAP_CLI_AGENT, the shared one.
    expect(marked((await a(["sessions"])).out)).toContain("id=chrome:1");
    expect(marked((await b(["sessions"])).out)).toContain("id=chrome:2");
    expect(marked((await call(["sessions"])).out)).toContain("id=chrome:3");
    expect((await call(["look", "--print"])).out).toContain("ZT03");
    // A use without SAP_CLI_AGENT moves the shared session only.
    expect((await call(["use", "2"])).code).toBe(0);
    expect((await a(["look", "--print"])).out).toContain("ZT01");
    expect((await call(["look", "--print"])).out).toContain("ZT02");
  });

  test("a bare command of an agent waits for that agent's commands before it, not for another agent's", async () => {
    const { web, call } = setup();
    web.add({ id: "chrome:1", system: "XYZ" }, { view: screen(1) });
    web.add({ id: "chrome:2", system: "XYZ" }, { view: screen(2), actMs: 900 });
    timeline(web, { "chrome:1": 200 });
    const a = agent(call, "a");
    const b = agent(call, "b");
    expect((await b(["use", "2"])).code).toBe(0);
    let bDone = false;
    const slow = b(["act", "key", "0"]).then((r) => ((bDone = true), r));
    await sleep(60);
    // a's use reads session 1 (200 ms); the bare look sent right after it waits for it, and answers from session 1.
    const use = a(["use", "1"]);
    await sleep(20);
    const look = await a(["look", "--print"]);
    expect(look.code).toBe(0);
    expect(look.out).toContain("ZT01");
    // b's action still runs: a never waited for it.
    expect(bDone).toBe(false);
    expect((await use).code).toBe(0);
    expect((await slow).code).toBe(0);
    expect((await b(["look", "--print"])).out).toContain("ZT02");
  });

  test("list numbers are the ones the agent's own sessions list showed (review finding 1 of #328)", async () => {
    const { web, call } = setup();
    web.add({ id: "chrome:1", system: "XYZ" }, { view: screen(1) });
    web.add({ id: "chrome:2", system: "XYZ" }, { view: screen(2) });
    const a = agent(call, "a");
    const b = agent(call, "b");
    expect((await a(["sessions"])).out).toMatch(/^2\. .*id=chrome:2/m);
    // Session 1 closes and a third opens: b's list shows 1. chrome:2, 2. chrome:3.
    web.sessions.splice(0, 1);
    web.add({ id: "chrome:3", system: "XYZ" }, { view: screen(3) });
    expect((await b(["sessions"])).out).toMatch(/^2\. .*id=chrome:3/m);
    expect((await a(["look", "--print", "--session", "2"])).out).toContain("ZT02");
    expect((await b(["look", "--print", "--session", "2"])).out).toContain("ZT03");
    expect((await a(["use", "2"])).code).toBe(0);
    expect((await a(["look", "--print"])).out).toContain("ZT02");
    // a's 1 is gone: said, never another session in its place.
    const gone = await a(["look", "--session", "1"]);
    expect(gone.code).toBe(1);
    expect(gone.err).toContain('No open SAP session matches "1"');
  });

  test("an agent's new session becomes its own active session, not the shared one", async () => {
    const { web, call } = setup();
    web.add(
      { id: "chrome:1", system: "XYZ", client: "100", transaction: "SMEN" },
      { view: screen(1), onAct: (x) => (x.do === "okcode" && x.value === "/oVA03" ? void web.add({ id: "chrome:4", openerSession: "chrome:1", system: "XYZ", client: "100", transaction: "VA03" }, { view: screen(4) }) : undefined) },
    );
    web.add({ id: "chrome:2", system: "XYZ", client: "100" }, { view: screen(2) });
    // A Web GUI tab the driver opens itself (openWebGuiTab), then sends the transaction to.
    web.add(
      { id: "chrome:5", system: "XYZ", client: "100", transaction: "SMEN" },
      {
        view: screen(5),
        openWebGuiTab: async () => {
          web.add({ id: "chrome:6", system: "XYZ", client: "100", transaction: "SMEN" }, { view: screen(6), onAct: (_x, t) => void (t.info.transaction = "VA03") });
          return { id: "chrome:6", verified: true };
        },
      },
    );
    const a = agent(call, "a");
    const b = agent(call, "b");
    expect((await a(["use", "1"])).code).toBe(0);
    expect((await b(["use", "chrome:5"])).code).toBe(0);
    expect((await call(["use", "2"])).code).toBe(0);
    const opened = await a(["new-session", "VA03"]);
    expect(opened.code).toBe(0);
    expect(opened.out).toContain("A new session opened");
    const tab = await b(["new-session", "VA03"]);
    expect(tab.code).toBe(0);
    expect(tab.out).toContain('New session: "chrome:6"');
    expect((await a(["look", "--print"])).out).toContain("ZT04");
    expect((await b(["look", "--print"])).out).toContain("ZT06");
    expect((await call(["look", "--print"])).out).toContain("ZT02");
  });

  test("an agent that has chosen no session starts on the shared active session, and keeps it when that one moves", async () => {
    const { web, call } = setup();
    for (const n of [1, 2]) web.add({ id: `chrome:${n}`, system: "XYZ" }, { view: screen(n) });
    const a = agent(call, "a");
    expect((await call(["use", "2"])).code).toBe(0);
    expect((await a(["look", "--print"])).out).toContain("ZT02");
    expect((await call(["use", "1"])).code).toBe(0);
    expect((await a(["look", "--print"])).out).toContain("ZT02");
    expect((await call(["look", "--print"])).out).toContain("ZT01");
  });

  test("an agent whose session closed is back on the shared active session", async () => {
    const { web, call } = setup();
    for (const n of [1, 2, 3]) web.add({ id: `chrome:${n}`, system: "XYZ" }, { view: screen(n) });
    const a = agent(call, "a");
    expect((await call(["use", "3"])).code).toBe(0);
    expect((await a(["use", "2"])).code).toBe(0);
    web.sessions.splice(1, 1);
    // The list read after it closed marks where a's bare commands go now.
    expect(marked((await a(["sessions"])).out)).toContain("id=chrome:3");
    const look = await a(["look", "--print"]);
    expect(look.code).toBe(0);
    expect(look.out).toContain("ZT03");
  });

  test("SAP GUI sessions: two agents' bare commands answer from their own sessions and take turns on the desktop", async () => {
    const { host } = fakeHost();
    const events: string[] = [];
    const slowHost: Transport = {
      async request<T>(op: string, params: Record<string, unknown> = {}): Promise<T> {
        const id = params.session ? `sapgui:${String(params.session)}` : "";
        if (!id || op === "info") return host.request<T>(op, params);
        events.push(`${id} ${op}`);
        await sleep(op === "screen" ? 150 : 0);
        events.push(`${id} end`);
        return host.request<T>(op, params);
      },
      close() {},
    };
    const scripting = sapguiSurface({}, { platform: "win32", transport: slowHost });
    const diag = new FakeSurface("sapgui", "diag");
    diag.add({ id: "diag:1", system: "XYZ", client: "100", where: "SAP GUI XYZ (DIAG)" }, { view: screen(3) });
    timeline(diag, { "diag:1": 200 }, events);
    const { call } = setup({ surfaces: [scripting, diag] });
    const a = agent(call, "a");
    const b = agent(call, "b");
    const s1 = "sapgui:/app/con[0]/ses[0]";
    expect((await a(["use", s1])).code).toBe(0);
    expect((await b(["use", "diag:1"])).code).toBe(0);
    events.length = 0;
    // Actions: a look right after the use could answer from the screen the use read, and send SAP GUI nothing.
    const [ra, rb] = await Promise.all([a(["act", "key", "0"]), b(["act", "key", "0"])]);
    expect([ra.code, rb.code]).toEqual([0, 0]);
    expect(ra.out).toContain("VA01");
    expect(ra.out).not.toContain("ZT03");
    expect(rb.out).toContain("ZT03");
    expect(events).toContain(`${s1} act`);
    expect(events).toContain("diag:1 act");
    // One keyboard and mouse: one session's requests, then the other's; the second says why it waited.
    expect(turns(events)).toHaveLength(2);
    expect(new Set(turns(events))).toEqual(new Set([s1, "diag:1"]));
    expect([ra.out, rb.out].filter((o) => o.includes("for a call on another SAP GUI session"))).toHaveLength(1);
  });

  test("a recording an agent started holds only its actions: another agent's action there, a command without SAP_CLI_AGENT, and their stop are refused", async () => {
    const { web, call, dir } = setup();
    web.add({ id: "chrome:1", system: "XYZ", transaction: "ZT01" }, { view: screen(1) });
    web.add({ id: "chrome:2", system: "XYZ", transaction: "ZT02" }, { view: screen(2) });
    const a = agent(call, "a");
    const b = agent(call, "b");
    expect((await a(["use", "1"])).code).toBe(0);
    expect((await a(["record", "start", "mine"])).code).toBe(0);
    // b may look at the session a records, not act in it.
    expect((await b(["use", "1"])).code).toBe(0);
    const refused = await b(["act", "key", "0"]);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain('agent "a"');
    expect(refused.err).toContain("chrome:1");
    const bare = await call(["act", "key", "0", "--session", "chrome:1"]);
    expect(bare.code).toBe(1);
    expect(bare.err).toContain('agent "a"');
    // Another session: runs, and is not recorded.
    expect((await b(["act", "key", "3", "--session", "chrome:2"])).code).toBe(0);
    const stop = await b(["record", "stop"]);
    expect(stop.code).toBe(1);
    expect(stop.err).toContain('agent "a"');
    expect((await b(["record", "note", "mine now"])).code).toBe(1);
    // a's own action is recorded, and a stops its recording.
    expect((await a(["act", "key", "0"])).code).toBe(0);
    expect((await a(["record", "stop"])).code).toBe(0);
    expect(web.acts()).toEqual([{ do: "key", key: 3 }, { do: "key", key: 0 }]);
    const saved = JSON.parse(readFileSync(join(dir, "tests", "mine.saptest.json"), "utf8")) as { steps: { action?: Action; note?: string }[] };
    expect(saved.steps.filter((s) => s.action).map((s) => [s.action?.do, s.action?.key])).toEqual([["key", 0]]);
    // Once it is stopped, b acts there again.
    expect((await b(["act", "key", "0"])).code).toBe(0);
    // A recording a command without SAP_CLI_AGENT starts: an agent's action there is refused, the commands without a name run.
    expect((await call(["record", "start", "theirs", "--session", "chrome:2"])).code).toBe(0);
    const agentThere = await b(["act", "key", "0", "--session", "chrome:2"]);
    expect(agentThere.code).toBe(1);
    expect(agentThere.err).toContain("a command without SAP_CLI_AGENT");
    expect((await call(["act", "key", "0", "--session", "chrome:2"])).code).toBe(0);
    expect((await call(["record", "stop"])).code).toBe(0);
  });

  test("the guard holds: SAP_WRITE=off refuses an agent's bare Save while another agent's bare step runs; with writes on, each runs on its agent's session", async () => {
    for (const write of ["off", "on"] as const) {
      const { web, call } = setup({ env: { SAP_WRITE: write } });
      const did: string[] = [];
      for (const n of [1, 2]) web.add({ id: `chrome:${n}`, system: "XYZ" }, { view: screen(n), assess, actMs: 100, onAct: (x) => void did.push(`chrome:${n} ${String(x.key)}`) });
      const a = agent(call, "a");
      const b = agent(call, "b");
      expect((await a(["use", "1"])).code).toBe(0);
      expect((await b(["use", "2"])).code).toBe(0);
      const [save, nav] = await Promise.all([a(["act", "key", "11"]), b(["act", "key", "0"])]);
      expect(nav.code).toBe(0);
      if (write === "off") {
        expect(save.code).toBe(1);
        expect(did).toEqual(["chrome:2 0"]);
      } else {
        expect(save.code).toBe(0);
        expect(did.sort()).toEqual(["chrome:1 11", "chrome:2 0"]);
      }
      for (const c of cleanups.splice(0).reverse()) await c();
    }
  });

  test("the agent comes only from the call itself: the MCP server ignores it, and the daemon's server keeps the shared session for whatever names no agent (the side panel)", async () => {
    for (const agents of [false, true]) {
      const web = new FakeSurface("webgui");
      for (const n of [1, 2]) web.add({ id: `chrome:${n}`, system: "XYZ" }, { view: screen(n) });
      const { server, registry } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off" }), surfaces: [web], agents });
      const client = new Client({ name: "test", version: "0" });
      const [x, y] = InMemoryTransport.createLinkedPair();
      await Promise.all([server.connect(x), client.connect(y)]);
      const look = async () => ((await client.callTool({ name: "sap_look", arguments: {} })) as { content: { text?: string }[] }).content[0]?.text ?? "";
      expect(((await client.callTool({ name: "sap_use", arguments: { session: "chrome:1" } })) as { isError?: boolean }).isError).not.toBe(true);
      await client.callTool({ name: "sap_use", arguments: { session: "chrome:2" }, _meta: { [AGENT_META]: "a" } });
      if (agents) {
        // The agent's use moved its own session only; a call or a side-panel recording that names none finds the shared one.
        expect(registry.activeOf("a")).toBe("chrome:2");
        expect((await registry.target()).id).toBe("chrome:1");
        expect(await look()).toContain("ZT01");
      } else {
        // An MCP client's _meta names no agent: its use moved the one active session.
        expect((await registry.target()).id).toBe("chrome:2");
        expect(await look()).toContain("ZT02");
      }
      await client.close();
      await server.close();
    }
  });

  test("an agent's name is letters, digits, '.', '_' or '-'", async () => {
    const { web, call } = setup();
    web.add({ id: "chrome:1", system: "XYZ" }, { view: screen(1) });
    const r = await call(["look"], { SAP_CLI_AGENT: "a b" });
    expect(r.code).toBe(2);
    expect(r.err).toContain("SAP_CLI_AGENT");
    expect(web.log).toHaveLength(0);
  });

  test("an agent's commands, bare or pinned, do not wait for another agent's commands queued behind its slow one, nor for a bare command without SAP_CLI_AGENT (review finding 3 of #351)", async () => {
    const { web, call } = setup();
    web.add({ id: "chrome:1", system: "XYZ" }, { view: screen(1) });
    web.add({ id: "chrome:2", system: "XYZ" }, { view: screen(2), actMs: 900 });
    const a = agent(call, "a");
    const b = agent(call, "b");
    expect((await a(["use", "1"])).code).toBe(0);
    expect((await b(["use", "2"])).code).toBe(0);
    let bDone = false;
    const slow = b(["act", "key", "0"]).then((r) => ((bDone = true), r));
    await sleep(60);
    // b's bare look waits for b's act; a bare command without SAP_CLI_AGENT waits for every command under way.
    const bLook = b(["look", "--print"]);
    const shared = call(["look", "--print"]);
    await sleep(60);
    // a's commands answer meanwhile, from a's session.
    const [bare, pinned] = await Promise.all([a(["look", "--print"]), a(["look", "--print", "--session", "chrome:1"])]);
    expect(bare.out).toContain("ZT01");
    expect(pinned.out).toContain("ZT01");
    expect(bDone).toBe(false);
    expect((await slow).code).toBe(0);
    expect((await bLook).out).toContain("ZT02");
    expect((await shared).code).toBe(0);
  });

  test("record code --session <number> drafts from the session the agent's own list numbered (review finding 2 of #351)", async () => {
    const { web, call } = setup();
    web.add({ id: "chrome:1", system: "XYZ" }, { view: screen(1) });
    web.add({ id: "chrome:2", system: "XYZ" }, { view: screen(2) });
    const a = agent(call, "a");
    const b = agent(call, "b");
    expect((await a(["sessions"])).out).toMatch(/^2\. .*id=chrome:2/m);
    expect((await a(["act", "key", "5", "--session", "2"])).code).toBe(0);
    // Session 1 closes and a third opens: b's list shows 1. chrome:2, 2. chrome:3.
    web.sessions.splice(0, 1);
    web.add({ id: "chrome:3", system: "XYZ" }, { view: screen(3) });
    expect((await b(["act", "key", "7", "--session", "chrome:3"])).code).toBe(0);
    expect((await b(["sessions"])).out).toMatch(/^2\. .*id=chrome:3/m);
    const draft = await a(["record", "code", "--print", "--session", "2"]);
    expect(draft.out).toContain("await sap.key(5);");
    expect(draft.out).not.toContain("sap.key(7)");
    expect((await b(["record", "code", "--print", "--session", "2"])).out).toContain("await sap.key(7);");
  });

  test("a daemon from before SAP_CLI_AGENT, still running after an upgrade, gets no agent's command: refused, with what to do (review finding 1 of #351)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sapold-"));
    const env: Env = { SAP_CLI_STATE_DIR: join(dir, "state") };
    const address = daemonAddress(env, dir);
    mkdirSync(address.stateDir, { recursive: true });
    // A 0.9.0 daemon: its status says no features; it runs every call it gets.
    const got: string[] = [];
    const old = createNetServer((s) => {
      let buf = "";
      s.setEncoding("utf8");
      s.on("data", (c: string) => {
        buf += c;
        const nl = buf.indexOf("\n");
        if (nl < 0) return;
        const req = JSON.parse(buf.slice(0, nl)) as { op: string };
        got.push(req.op);
        const status = { pid: 1, version: "0.9.0", cwd: dir, startedAt: "", lastCallAt: "", idleExitMinutes: 30, calls: 0, settings: {} };
        s.end(`${JSON.stringify(req.op === "status" ? { ok: true, status } : req.op === "pick" ? { ok: true, pick: { view: "" } } : { ok: true, result: { content: [{ type: "text", text: "ran" }] } })}\n`);
      });
    });
    await new Promise<void>((r) => old.listen(address.path, r));
    writeFileSync(address.tokenFile, "token", { mode: 0o600 });
    cleanups.push(async () => {
      await new Promise<void>((r) => old.close(() => r()));
      rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
    });
    const run = async (argv: string[], more: Env) => {
      const err: string[] = [];
      const ctx: AgentContext = { env: { ...env, ...more }, cwd: dir, out: () => {}, err: (l) => err.push(l), start: async () => {}, startTimeoutMs: 500 };
      return { code: await agentCommand(argv, ctx), err: err.join("\n") };
    };
    for (const argv of [["act", "key", "11"], ["pick"]]) {
      const r = await run(argv, { SAP_CLI_AGENT: "a" });
      expect(r.code).toBe(1);
      expect(r.err).toContain("SAP_CLI_AGENT");
      expect(r.err).toContain("sap-ui-automation daemon stop");
    }
    expect(got.filter((op) => op !== "status")).toEqual([]);
    // Without SAP_CLI_AGENT: as before.
    await run(["act", "key", "0"], {});
    expect(got).toContain("call");
  });
});

describe("masking", () => {
  test("SAP_MASK_FIELDS: a refusal the daemon gives before the call reaches the server shows no listed value", async () => {
    const { web, call } = setup({ env: { SAP_MASK_FIELDS: "ZHDR-CUST" } });
    const view = (n: number) => `TRANSACTION ZT0${n}  PROGRAM ZPROG  SCREEN 100  SYSTEM XYZ (100)\nctxtZHDR-CUST  field  Customer = "987654"  (edit)\nsbar  status  S: Ready`;
    // The active session (the first) is not one that "Order of" fits.
    web.add({ id: "chrome:3", system: "XYZ", title: "Start" }, { view: view(3) });
    web.add({ id: "chrome:1", system: "XYZ", title: "Order of 987654 one" }, { view: view(1) });
    web.add({ id: "chrome:2", system: "XYZ", title: "Order of 987654 two" }, { view: view(2) });
    const look = await call(["look", "--session", "chrome:1", "--print"]);
    expect(look.out).toContain("[masked]");
    expect(look.out).not.toContain("987654");
    // "Order of" fits both sessions: the refusal lists them, titles masked as the server masks its answers.
    const r = await call(["look", "--session", "Order of"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain('"Order of" fits 2 sessions');
    expect(r.err).not.toContain("987654");
    // pick's refusal too.
    const p = await call(["pick", "--session", "Order of"]);
    expect(p.code).toBe(1);
    expect(p.err).toContain('"Order of" fits 2 sessions');
    expect(p.err).not.toContain("987654");
  });
});
