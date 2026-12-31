// A session stopped in the ABAP Debugger (live, ECC, 2026-12-07): SAP GUI answers no scripting call about
// it, so the host reads sessions with a time limit (ps/host-lib.ps1 Read-Places) and the agent is told why.
import { describe, expect, test } from "bun:test";
import { decide, policyFromEnv } from "../../../src/guard/guard.js";
import { ActionError } from "../../../src/core/types.js";
import { normalizeAction } from "../../../src/guard/action.js";
import { debuggerCommand, debuggerCommandRefusal } from "../../../src/guard/words.js";
import type { DiagScreen, DiagWindow } from "../../../src/surfaces/diag/decoder/index.js";
import { assessDiag } from "../../../src/surfaces/diag/index.js";
import { assessAction as webAssess } from "../../../src/surfaces/webgui/assess.js";
import { assess } from "../../../src/surfaces/sapgui/assess.js";
import type { SessionsFacts, Transport } from "../../../src/surfaces/sapgui/facts.js";
import { HostError, HostTimeout } from "../../../src/surfaces/sapgui/host.js";
import { holdingDebugger, sapguiSurface, stoppedAt } from "../../../src/surfaces/sapgui/index.js";
import { screen } from "./fixtures.js";

/** VA03's initial screen as the Web GUI's view shows it. */
const WEB_VA03 = [
  "TRANSACTION VA03  PROGRAM SAPMV45A  SCREEN 102  SYSTEM XYZ (100) host",
  'WINDOW wnd[0]  "Display Sales Order: Initial Screen"',
  "wnd[0]/tbar[0]/okcd  command-field",
  "wnd[0]/tbar[0]/btn[0]  button  Enter (Enter)",
  'wnd[0]/usr/ctxtVBAK-VBELN  field  Order = "5000"  (edit)',
].join("\n");

/** VA03's initial screen as DIAG reads it. */
const DIAG_VA03 = {
  mode: 0,
  step: 1,
  session: { language: "E", tcode: "VA03" },
  windows: [
    {
      index: 0, modal: false, title: "Display Sales Order: Initial Screen", program: "SAPMV45A", dynpro: "0102", guiStatus: "", guiStatusProgram: "", size: { rows: 17, cols: 124 }, menus: [], toolbar: [], keys: [], tabstrips: [], tables: [], controls: [], containers: [], elements: [],
    } as unknown as DiagWindow,
  ],
} as unknown as DiagScreen;

const VA03 = "/app/con[0]/ses[0]";
/** VA03's session as the host says it: number 1, what the debugger's title "ABAP Debugger(1)" names. */
const VA03_INFO = { id: VA03, busy: false, transaction: "VA03", program: "SAPMV45A", sessionNumber: 1 };
const DBG = "/app/con[0]/ses[1]";
const AT = { session: 1, program: "SAPMV45A", screen: "0102", line: "19", event: "PAI" };

/** VA03 waits in the debugger: the host lists the debugger, and VA03 among the sessions that do not answer. */
const HELD: SessionsFacts = {
  active: DBG,
  connections: [
    {
      id: "/app/con[0]",
      description: "ECC",
      disabledByServer: false,
      sessions: [{ id: DBG, busy: false, system: "ABA", client: "800", user: "U", transaction: "S000", program: "RSTPDAMAIN", sessionNumber: 2, windows: [{ id: "wnd[0]", title: "ABAP Debugger(1)  (Exclusive)" }], debugger: AT }],
      stopped: [{ id: VA03 }],
    },
  ],
};
/** VA03 answers (a long step, busy): the debugger that names its number does not hold it. */
const ANSWERS: SessionsFacts = {
  active: VA03,
  connections: [{ id: "/app/con[0]", description: "ECC", disabledByServer: false, sessions: [{ id: VA03, busy: true, sessionNumber: 1 }] }],
};

function host(answer: (op: string, params: Record<string, unknown>) => Promise<unknown>) {
  const asked: string[] = [];
  let aborted: Error | undefined;
  const t: Transport = {
    request<T>(op: string, params: Record<string, unknown> = {}) {
      asked.push(op);
      return answer(op, params) as Promise<T>;
    },
    close() {},
    abort(e) {
      aborted = e;
    },
  };
  return { t, asked, aborted: () => aborted };
}

const never = () => new Promise<never>(() => {});

describe("ABAP Debugger", () => {
  test("the sessions list says which session the debugger holds and where it stopped", async () => {
    const { t } = host(async () => HELD);
    const list = await sapguiSurface({}, { platform: "win32", transport: t }).discover();
    const dbg = list.find((s) => s.id === `sapgui:${DBG}`);
    expect(dbg?.title).toBe("ABAP Debugger of session 1, stopped at SAPMV45A screen 0102, line 19 (PAI)");
    const held = list.find((s) => s.id === `sapgui:${VA03}`);
    expect(held?.title).toBe(`(stopped in the ABAP Debugger, session sapgui:${DBG})`);
  });

  test("only stopped sessions show up: the list is not taken for scripting being off", async () => {
    const { t } = host(async () => ({ active: "", connections: [{ ...HELD.connections[0], sessions: [] }] }));
    const list = await sapguiSurface({}, { platform: "win32", transport: t }).discover();
    expect(list.map((s) => s.title)).toEqual(["(does not answer)"]);
  });

  test("a session stopped before the host started is listed by the id discovery saw", async () => {
    let facts: SessionsFacts = ANSWERS;
    const { t } = host(async () => facts);
    const surface = sapguiSurface({}, { platform: "win32", transport: t });
    await surface.discover();
    // A new host: it never read VA03, which answers nothing now.
    facts = { ...HELD, connections: [{ ...(HELD.connections[0] as SessionsFacts["connections"][number]), stopped: [{}] }] };
    const held = (await surface.discover()).find((s) => s.id === `sapgui:${VA03}`);
    expect(held?.title).toBe(`(stopped in the ABAP Debugger, session sapgui:${DBG})`);
    // Once nothing is stopped, a session closed since is forgotten.
    const { stopped: _none, ...answering } = HELD.connections[0] as SessionsFacts["connections"][number];
    facts = { active: DBG, connections: [answering] };
    expect((await surface.discover()).map((s) => s.id)).toEqual([`sapgui:${DBG}`]);
    facts = { ...HELD, connections: [{ ...(HELD.connections[0] as SessionsFacts["connections"][number]), stopped: [{}] }] };
    expect((await surface.discover()).map((s) => s.id)).toEqual([`sapgui:${DBG}`]);
  });

  test("a debugger whose session answers holds nothing", () => {
    const con = { ...HELD.connections[0], sessions: [...(HELD.connections[0]?.sessions ?? []), { id: VA03, busy: false, sessionNumber: 1 }] } as SessionsFacts["connections"][number];
    expect(holdingDebugger(con)).toBeUndefined();
    expect(holdingDebugger(HELD.connections[0] as SessionsFacts["connections"][number])?.id).toBe(DBG);
    expect(stoppedAt(AT)).toBe("SAPMV45A screen 0102, line 19 (PAI)");
  });

  test("a stopped session is said at once, with the debugger to read", async () => {
    const { t } = host(async () => {
      throw new HostError(`STOPPED: ${DBG}|2|SAPMV45A screen 0102, line 19 (PAI)`);
    });
    const driver = await sapguiSurface({}, { platform: "win32", transport: t }).open({ id: `sapgui:${VA03}`, surface: "sapgui", where: "t" });
    const e = await driver.look({ compact: false }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ActionError);
    expect((e as Error).message).toContain(`sapgui:${DBG}`);
    expect((e as Error).message).toContain("SAPMV45A screen 0102, line 19 (PAI)");
    expect((e as Error).message).toContain("continue (F8)");
  });

  test("an action that stops at a breakpoint is given up and said, not waited on for minutes", async () => {
    const main = host(async (op) => (op === "screen" ? screen("va03") : op === "info" ? VA03_INFO : never()));
    const side = host(async () => HELD);
    const s = sapguiSurface({}, { platform: "win32", transport: main.t, watchTransport: side.t, watchMs: { first: 10, every: 10 } });
    const driver = await s.open({ id: `sapgui:${VA03}`, surface: "sapgui", where: "t" });
    const e = await driver.act({ do: "key", key: 0 }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ActionError);
    expect((e as Error).message).toStartWith("The step stopped at a breakpoint");
    expect((e as Error).message).toContain(`sapgui:${DBG}`);
    expect((e as Error).message).toContain("at SAPMV45A screen 0102, line 19 (PAI)");
    // The stuck host is stopped: the next request starts a new one.
    expect(main.aborted()?.message).toBe((e as Error).message);
  });

  test("a long step whose session answers is waited on", async () => {
    let finish: (v: unknown) => void = () => {};
    const main = host(async (op) => (op === "screen" ? screen("va03") : op === "info" ? VA03_INFO : new Promise((r) => (finish = r))));
    const side = host(async () => ANSWERS);
    const s = sapguiSurface({}, { platform: "win32", transport: main.t, watchTransport: side.t, watchMs: { first: 5, every: 5 } });
    const driver = await s.open({ id: `sapgui:${VA03}`, surface: "sapgui", where: "t" });
    const acting = driver.act({ do: "key", key: 0 });
    // Until two polls, not a fixed time: a 5 ms timer takes about 16 ms on Windows.
    for (const end = Date.now() + 2_000; side.asked.length < 2 && Date.now() < end; ) await Bun.sleep(5);
    expect(side.asked.length).toBeGreaterThan(1);
    finish({ done: true });
    expect(await acting).toBe("key 0");
    expect(main.aborted()).toBeUndefined();
  });

  test("a watch that ran out of time while SAP GUI showed its scripting notice goes quiet; the step goes on", async () => {
    let finish: (v: unknown) => void = () => {};
    const main = host(async (op) => (op === "screen" ? screen("va03") : op === "info" ? VA03_INFO : new Promise((r) => (finish = r))));
    // A new watch host would attach again: SAP GUI asks the person on each attach where the system forces its notice.
    const side = host(async () => {
      throw new HostTimeout("SAP GUI did not answer within 20 s.", [{ title: "SAP GUI Security", text: "Allow scripting access to this connection?" }], true);
    });
    const s = sapguiSurface({}, { platform: "win32", transport: main.t, watchTransport: side.t, watchMs: { first: 5, every: 5 } });
    const driver = await s.open({ id: `sapgui:${VA03}`, surface: "sapgui", where: "t" });
    const acting = driver.act({ do: "key", key: 0 });
    for (const end = Date.now() + 2_000; side.asked.length < 1 && Date.now() < end; ) await Bun.sleep(5);
    await Bun.sleep(100);
    expect(side.asked).toEqual(["sessions"]);
    finish({ done: true });
    expect(await acting).toBe("key 0");
    expect(main.aborted()).toBeUndefined();
  });

  test("a watch whose read failed otherwise asks again: no box, or a box that is no scripting notice", async () => {
    let finish: (v: unknown) => void = () => {};
    const main = host(async (op) => (op === "screen" ? screen("va03") : op === "info" ? VA03_INFO : new Promise((r) => (finish = r))));
    let n = 0;
    const side = host(async () => {
      throw n++ % 2 ? new HostTimeout("SAP GUI did not answer within 20 s and shows no dialog box.", []) : new HostTimeout("SAP GUI did not answer within 20 s.", [{ title: "Save As", text: "" }], false);
    });
    const s = sapguiSurface({}, { platform: "win32", transport: main.t, watchTransport: side.t, watchMs: { first: 5, every: 5 } });
    const driver = await s.open({ id: `sapgui:${VA03}`, surface: "sapgui", where: "t" });
    const acting = driver.act({ do: "key", key: 0 });
    for (const end = Date.now() + 2_000; side.asked.length < 2 && Date.now() < end; ) await Bun.sleep(5);
    expect(side.asked.length).toBeGreaterThan(1);
    finish({ done: true });
    expect(await acting).toBe("key 0");
  });

  test("a quick action asks no second host", async () => {
    const main = host(async (op) => (op === "screen" ? screen("va03") : { done: true }));
    const side = host(async () => HELD);
    const driver = await sapguiSurface({}, { platform: "win32", transport: main.t, watchTransport: side.t }).open({ id: `sapgui:${VA03}`, surface: "sapgui", where: "t" });
    await driver.act({ do: "key", key: 0 });
    expect(side.asked).toEqual([]);
  });

  test("/h starts the debugger: judged as a write, refused with writes off and said as such", () => {
    expect(debuggerCommand("/h")).toBeDefined();
    expect(debuggerCommand(" /HS ")).toBeDefined();
    expect(debuggerCommand("/hx")).toBeUndefined();
    expect(debuggerCommand("/nVA03")).toBeUndefined();
    const a = assess(screen("va03"), { do: "okcode", value: "/h" }, undefined);
    expect(a.risk).toBe("commit");
    expect(a.reason).toContain("ABAP Debugger");
    const v = decide(policyFromEnv({ SAP_WRITE: "off" }), { do: "okcode", value: "/h" }, a);
    expect(v.run ? "" : v.refused).toContain("switches on the ABAP Debugger");
  });

  test("/h and /hs with writes off: a refusal of its own (what it does, ask the user), never the hand-off of a document to save; SAP GUI, Web GUI, DIAG", () => {
    const off = policyFromEnv({ SAP_WRITE: "off" });
    for (const code of ["/h", "/hs"]) {
      const action = { do: "okcode", value: code } as const;
      const web = webAssess(normalizeAction(action), WEB_VA03, [], { language: "EN" });
      for (const [surface, a] of [["sapgui", assess(screen("va03"), action, undefined)], ["webgui", web], ["diag", assessDiag(DIAG_VA03, action)]] as const) {
        expect(`${surface} ${a.risk}`).toBe(`${surface} commit`);
        expect(a.refusal).toBe(debuggerCommandRefusal(code));
        for (const visible of [undefined, "window", "tab"] as const)
          for (const again of [false, true]) {
            const v = decide(off, action, a, again, false, visible);
            const text = v.run ? "" : v.refused;
            expect(text).toStartWith(`${code} was not sent: it switches on the ABAP Debugger`);
            expect(text).toContain(`switch it on (${code})`);
            expect(text).toContain("ask the user");
            expect(text).toContain("writes are off");
            expect(text).not.toContain("locked");
            expect(text).not.toContain("save");
          }
        expect(decide(policyFromEnv({ SAP_WRITE: "on" }), action, a).run).toBe(true);
      }
    }
    // Another command the server cannot classify keeps the general refusal.
    const other = assess(screen("va03"), { do: "okcode", value: "/hx" }, undefined);
    expect(other.refusal).toBeUndefined();
  });
});
