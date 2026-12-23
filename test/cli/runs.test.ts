/**
 * Independent CLI runs at the same time (SAP-25): two terminals or two agents on one daemon, each with its own
 * SAP_CLI_RUN. Calls on different browser sessions overlap; calls on one session, and on every SAP GUI session
 * (scripting or DIAG: one keyboard, one mouse), take turns; a run's active session is its own; a session one run uses
 * is refused to the others, naming the holder. SAP and Chrome are faked (FakeSurface, the fake SAP GUI host).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AgentContext, agentCommand } from "../../src/cli/agent.js";
import { type Daemon, type Env, startDaemon } from "../../src/cli/daemon.js";
import { policyFromEnv } from "../../src/core/guard.js";
import { Registry } from "../../src/core/registry.js";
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

function setup(o: { env?: Env; surfaces?: Surface[]; holdMs?: number } = {}) {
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
          daemons.push(await startDaemon({ address, env: c.env, cwd: c.cwd, surfaces, idleMs: 60_000, ...(o.holdMs !== undefined ? { holdMs: o.holdMs } : {}) }));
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
  /** The calls of one run: SAP_CLI_RUN=<name>; "" for the run without it. */
  const as = (name: string) => (argv: string[], more: Env = {}) => call(argv, name ? { SAP_CLI_RUN: name, ...more } : more);
  return { dir, web, daemons, call, as, base };
}

describe("calls at the same time", () => {
  test("two browser sessions overlap slow reads and actions; calls on one session run one after the other", async () => {
    const { web, as, daemons } = setup();
    web.add({ id: "chrome:1", system: "XYZ" }, { view: screen(1) });
    web.add({ id: "chrome:2", system: "XYZ" }, { view: screen(2) });
    const events = timeline(web, { "chrome:1": 250, "chrome:2": 250 });
    const [a, b] = [as("a"), as("b")];
    await a(["sessions"]);
    // Two runs, two sessions: both reads are under way before either ends.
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
        await sleep(op === "screen" ? 60 : 0);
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
    const { as } = setup({ surfaces: [scripting, diag, web] });
    const [a, b, c] = [as("a"), as("b"), as("c")];
    expect((await a(["sessions"])).code).toBe(0);
    events.length = 0;
    const s1 = "sapgui:/app/con[0]/ses[0]";
    const [ra, rb, rc] = await Promise.all([a(["look", "--session", s1]), b(["look", "--session", "diag:1"]), c(["look", "--session", "chrome:1"])]);
    expect([ra.code, rb.code, rc.code]).toEqual([0, 0, 0]);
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

describe("each run has its own active session", () => {
  test("use in one run does not move another's; sessions marks each run's own", async () => {
    const { web, as } = setup();
    web.add({ id: "chrome:1", system: "XYZ" }, { view: screen(1) });
    web.add({ id: "chrome:2", system: "XYZ" }, { view: screen(2) });
    const [a, b] = [as("a"), as("b")];
    expect((await a(["use", "1"])).code).toBe(0);
    expect((await b(["use", "2"])).code).toBe(0);
    expect((await a(["look", "--print"])).out).toContain("ZT01");
    expect((await b(["look", "--print"])).out).toContain("ZT02");
    expect((await a(["sessions"])).out.split("\n")[0]).toContain("* webgui");
    expect((await b(["sessions"])).out.split("\n")[1]).toContain("* webgui");
    // The run without SAP_CLI_RUN is one more run: both sessions are held, so its look is refused.
    expect((await as("")(["look", "--print"])).code).toBe(1);
  });

  test("a run that names no session starts on the first session no other run holds", async () => {
    const { web, as } = setup();
    web.add({ id: "chrome:1", system: "XYZ" }, { view: screen(1) });
    web.add({ id: "chrome:2", system: "XYZ" }, { view: screen(2) });
    const [a, b, c] = [as("a"), as("b"), as("c")];
    expect((await a(["look", "--print"])).out).toContain("ZT01");
    expect((await b(["look", "--print"])).out).toContain("ZT02");
    // None free: refused, naming who holds the first.
    const r = await c(["look"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain('chrome:1 is in use by run "a"');
  });
});

describe("a session one run uses is refused to the others", () => {
  test("the refusal names the holder and runs nothing; the session is free once its run has made no call for the hold time", async () => {
    const { web, as } = setup({ holdMs: 400 });
    web.add({ id: "chrome:1", system: "XYZ" }, { view: screen(1), assess });
    web.add({ id: "chrome:2", system: "XYZ" }, { view: screen(2), assess });
    const [a, b] = [as("a"), as("b")];
    expect((await a(["act", "key", "0", "--session", "chrome:1"])).code).toBe(0);
    const looks = web.log.filter((l) => l.op === "look").length;
    for (const argv of [["look", "--session", "chrome:1"], ["act", "key", "0", "--session", "1"], ["use", "chrome:1"], ["screenshot", "--session", "chrome:1"], ["record", "start", "t", "--session", "chrome:1"]]) {
      const r = await b(argv);
      expect(r.code).toBe(1);
      expect(r.err).toContain('Session chrome:1 is in use by run "a"');
      expect(r.err).toContain("not run");
      expect(r.err).toContain("sessions lists them");
    }
    // Nothing reached the session: no act, no look, no screenshot.
    expect(web.acts()).toEqual([{ do: "key", key: 0 }]);
    expect(web.log.filter((l) => l.op === "look").length).toBe(looks);
    expect(web.log.some((l) => l.op === "screenshot")).toBe(false);
    // The other session is b's to use meanwhile.
    expect((await b(["act", "key", "0", "--session", "chrome:2"])).code).toBe(0);
    // a makes no call for the hold time: the session goes to the next run that uses it, and a is told.
    await sleep(450);
    expect((await b(["look", "--session", "chrome:1"])).code).toBe(0);
    const back = await a(["look", "--session", "chrome:1"]);
    expect(back.code).toBe(1);
    expect(back.err).toContain('Session chrome:1 is in use by run "b"');
  });

  test("the run without SAP_CLI_RUN is named as such", async () => {
    const { web, as } = setup();
    web.add({ id: "chrome:1", system: "XYZ" }, { view: screen(1) });
    expect((await as("")(["look"])).code).toBe(0);
    const r = await as("b")(["look", "--session", "chrome:1"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("Session chrome:1 is in use by the run without SAP_CLI_RUN");
  });

  test("while a call runs, its run can switch sessions; the call stays on its session, and another run is refused there", async () => {
    const { web, as } = setup();
    web.add({ id: "chrome:1", system: "XYZ" }, { view: screen(1), actMs: 600 });
    web.add({ id: "chrome:2", system: "XYZ" }, { view: screen(2) });
    const [a, b] = [as("a"), as("b")];
    expect((await a(["use", "1"])).code).toBe(0);
    let done = false;
    const slow = a(["act", "key", "0"]).then((r) => ((done = true), r));
    await sleep(60);
    // a switches to session 2 while its act runs on session 1: the switch does not wait for the act.
    expect((await a(["use", "2"])).code).toBe(0);
    expect(done).toBe(false);
    // b may not take session 1 while a's call is under way there.
    const r = await b(["use", "1"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain('Session chrome:1 is in use by run "a"');
    expect((await slow).code).toBe(0);
    expect(web.log.filter((l) => l.op === "act-end")).toHaveLength(1);
    // a's next call without a session goes to session 2.
    expect((await a(["look", "--print"])).out).toContain("ZT02");
  });

  test("sessions says which sessions other runs hold; daemon status lists the runs", async () => {
    const { web, as } = setup();
    web.add({ id: "chrome:1", system: "XYZ" }, { view: screen(1) });
    web.add({ id: "chrome:2", system: "XYZ" }, { view: screen(2) });
    const [a, b] = [as("a"), as("b")];
    await a(["look", "--session", "chrome:1"]);
    const list = await b(["sessions"]);
    expect(list.code).toBe(0);
    expect(list.out).toContain('In use by other runs: chrome:1 (run "a").');
    expect((await a(["sessions"])).out).not.toContain("In use by other runs");
    await b(["look", "--session", "chrome:2"]);
    const status = await a(["daemon", "status"]);
    expect(status.out).toContain('run "a": chrome:1');
    expect(status.out).toContain('run "b": chrome:2');
  });

  test("SAP_CLI_RUN takes a name of letters, digits, '.', '_' or '-'", async () => {
    const { web, as } = setup();
    web.add({ id: "chrome:1", system: "XYZ" });
    const r = await as("two words")(["look"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("SAP_CLI_RUN");
    expect(web.log).toEqual([]);
  });
});

describe("recording and stopping while other runs work", () => {
  test("a recording is its run's: another run can neither stop it nor start one, and its session stays held past the hold time", async () => {
    const { web, as, dir } = setup({ holdMs: 200 });
    web.add({ id: "chrome:1", system: "XYZ", transaction: "ZT01" }, { view: screen(1) });
    web.add({ id: "chrome:2", system: "XYZ", transaction: "ZT02" }, { view: screen(2) });
    const [a, b] = [as("a"), as("b")];
    expect((await a(["record", "start", "mine", "--session", "chrome:1"])).code).toBe(0);
    expect((await a(["act", "key", "0", "--session", "chrome:1"])).code).toBe(0);
    for (const argv of [["record", "stop"], ["record", "note", "x"], ["record", "undo"], ["record", "start", "theirs", "--session", "chrome:2"]]) {
      const r = await b(argv);
      expect(r.code).toBe(1);
      expect(r.err).toContain('the recording on session chrome:1 belongs to run "a"');
    }
    // b works in its own session meanwhile: its action is not in a's recording.
    expect((await b(["act", "key", "3", "--session", "chrome:2"])).code).toBe(0);
    await sleep(250);
    // a made no call for the hold time, but it is recording session 1: still a's.
    const r = await b(["look", "--session", "chrome:1"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain('Session chrome:1 is in use by run "a", which is recording it');
    const stop = await a(["record", "stop"]);
    expect(stop.code).toBe(0);
    const saved = JSON.parse(readFileSync(join(dir, "tests", "mine.saptest.json"), "utf8")) as { steps: { action?: Action }[] };
    expect(saved.steps.filter((s) => s.action).map((s) => [s.action?.do, s.action?.key])).toEqual([["key", 0]]);
  });

  test("daemon stop while calls run on two sessions: both finish first, then a recording still on is saved as incomplete", async () => {
    const { web, as, daemons, dir } = setup();
    web.add({ id: "chrome:1", system: "XYZ", transaction: "ZT01" }, { view: screen(1), actMs: 300 });
    web.add({ id: "chrome:2", system: "XYZ", transaction: "ZT02" }, { view: screen(2), actMs: 300 });
    const [a, b] = [as("a"), as("b")];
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

describe("the guard holds for every run", () => {
  test("SAP_WRITE=off: one run's write is refused while another run's step runs at the same time; with writes on, both run", async () => {
    for (const write of ["off", "on"] as const) {
      const { web, as } = setup({ env: { SAP_WRITE: write } });
      web.add({ id: "chrome:1", system: "XYZ" }, { view: screen(1), assess, actMs: 100 });
      web.add({ id: "chrome:2", system: "XYZ" }, { view: screen(2), assess, actMs: 100 });
      const [save, nav] = await Promise.all([as("a")(["act", "key", "11", "--session", "chrome:1"]), as("b")(["act", "key", "0", "--session", "chrome:2"])]);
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

describe("masking", () => {
  test("SAP_MASK_FIELDS: a refusal the daemon gives before the call reaches the server shows no listed value", async () => {
    const { web, as } = setup({ env: { SAP_MASK_FIELDS: "ZHDR-CUST" } });
    const view = (n: number) => `TRANSACTION ZT0${n}  PROGRAM ZPROG  SCREEN 100  SYSTEM XYZ (100)\nctxtZHDR-CUST  field  Customer = "987654"  (edit)\nsbar  status  S: Ready`;
    web.add({ id: "chrome:1", system: "XYZ", title: "Order of 987654 one" }, { view: view(1) });
    web.add({ id: "chrome:2", system: "XYZ", title: "Order of 987654 two" }, { view: view(2) });
    const look = await as("a")(["look", "--session", "chrome:1", "--print"]);
    expect(look.out).toContain("[masked]");
    expect(look.out).not.toContain("987654");
    // "Order of" fits both sessions: the refusal lists them, titles masked as the server masks its answers.
    const r = await as("b")(["look", "--session", "Order of"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain('"Order of" fits 2 sessions');
    expect(r.err).not.toContain("987654");
  });
});

describe("Registry with callers", () => {
  test("an active session per caller and a claim on each session a call resolves; without callers, one active session as before", async () => {
    const s = new FakeSurface("webgui");
    s.add({ id: "chrome:1" });
    s.add({ id: "chrome:2" });
    const plain = new Registry([s], policyFromEnv({}));
    await plain.discover();
    expect(plain.active).toBe("chrome:1");
    plain.active = "chrome:2";
    expect(plain.active).toBe("chrome:2");

    let me: string | undefined;
    const claimed: string[] = [];
    const held = new Set<string>();
    const r = new Registry([s], policyFromEnv({}));
    r.callers = {
      current: () => me,
      claim: (info) => {
        if (held.has(info.id) && me !== "a") throw new Error(`${info.id} is a's`);
        claimed.push(`${me ?? ""} ${info.id}`);
      },
      free: (info) => !held.has(info.id) || me === "a",
    };
    me = "a";
    expect((await r.target()).id).toBe("chrome:1");
    held.add("chrome:1");
    // b, and the caller with no name, have no active session yet: the first one free.
    me = "b";
    expect((await r.target()).id).toBe("chrome:2");
    await expect(r.target("chrome:1")).rejects.toThrow("chrome:1 is a's");
    me = undefined;
    expect((await r.target()).id).toBe("chrome:2");
    expect(claimed).toEqual(["a chrome:1", "b chrome:2", " chrome:2"]);
    me = "a";
    expect(r.active).toBe("chrome:1");
    r.active = "chrome:2";
    me = "b";
    r.active = "chrome:1";
    me = "a";
    expect(r.active).toBe("chrome:2");
    me = "b";
    expect(r.active).toBe("chrome:1");
    me = undefined;
    expect(r.active).toBe("chrome:2");
  });
});
