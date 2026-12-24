/**
 * CLI calls at the same time (SAP-25): two terminals, or an agent's parallel calls, on one daemon. Calls on different
 * browser sessions overlap; calls on one session, and on every SAP GUI session (scripting or DIAG: one keyboard, one
 * mouse), take turns in the order they came; a call that names no session finds it after the calls before it. SAP and
 * Chrome are faked (FakeSurface, the fake SAP GUI host).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AgentContext, agentCommand } from "../../src/cli/agent.js";
import { type Daemon, type Env, startDaemon } from "../../src/cli/daemon.js";
import type { Action, Assessment, Driver, SessionInfo, Surface } from "../../src/core/types.js";
import type { Transport } from "../../src/sapgui/facts.js";
import { sapguiSurface } from "../../src/sapgui/index.js";
import { FakeSurface } from "../helpers/fakes.js";
import { fakeHost } from "../sapgui/fixtures.js";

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
    expect((await b(["daemon", "stop"])).out).toBe("sap-ui-automation daemon stopped.");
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
