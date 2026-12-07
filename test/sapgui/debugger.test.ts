// A session stopped in the ABAP Debugger (live, ECC, 2026-12-07): SAP GUI answers no scripting call about
// it, so the host reads sessions with a time limit (ps/host-lib.ps1 Read-Places) and the agent is told why.
import { describe, expect, test } from "bun:test";
import { decide, policyFromEnv } from "../../src/core/guard.js";
import { ActionError } from "../../src/core/types.js";
import { debuggerCommand } from "../../src/core/words.js";
import { assess } from "../../src/sapgui/assess.js";
import type { Screen, SessionsFacts, Transport } from "../../src/sapgui/facts.js";
import { HostError } from "../../src/sapgui/host.js";
import { holdingDebugger, IN_DEBUGGER, sapguiSurface, stoppedAt } from "../../src/sapgui/index.js";
import { screen } from "./fixtures.js";

const VA03 = "/app/con[0]/ses[0]";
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

const DEBUGGER_SCREEN: Screen = {
  transaction: "S000",
  program: "RSTPDAMAIN",
  screen: "100",
  language: "EN",
  activeWindow: "wnd[0]",
  windows: [
    {
      id: "wnd[0]",
      title: "ABAP Debugger(1)",
      controls: [
        { id: "wnd[0]/tbar[0]/okcd", type: "GuiOkCodeField", name: "okcd", text: "", changeable: true },
        { id: "wnd[0]/tbar[1]/btn[8]", type: "GuiButton", name: "btn[8]", text: "", tip: "Continue (F8)", changeable: true },
      ],
    },
  ],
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

  test("no action runs in the debugger's own screen, whatever the write setting", async () => {
    const { t, asked } = host(async (op) => (op === "screen" ? DEBUGGER_SCREEN : { done: true }));
    const driver = await sapguiSurface({}, { platform: "win32", transport: t }).open({ id: `sapgui:${DBG}`, surface: "sapgui", where: "t" });
    for (const action of [{ do: "key", key: 8 }, { do: "press", id: "wnd[0]/tbar[1]/btn[8]" }, { do: "okcode", value: "/n" }]) {
      await expect(driver.assess(action)).rejects.toThrow(IN_DEBUGGER);
      await expect(driver.act(action)).rejects.toThrow(IN_DEBUGGER);
    }
    expect(asked).not.toContain("act");
    // Reading it works.
    expect(await driver.look({ compact: false })).toContain("ABAP Debugger(1)");
  });

  test("an action that stops at a breakpoint is given up and said, not waited on for minutes", async () => {
    const main = host(async (op) => (op === "screen" ? screen("va03") : never()));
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
    const main = host(async (op) => (op === "screen" ? screen("va03") : new Promise((r) => (finish = r))));
    const side = host(async () => ANSWERS);
    const s = sapguiSurface({}, { platform: "win32", transport: main.t, watchTransport: side.t, watchMs: { first: 5, every: 5 } });
    const driver = await s.open({ id: `sapgui:${VA03}`, surface: "sapgui", where: "t" });
    const acting = driver.act({ do: "key", key: 0 });
    await new Promise((r) => setTimeout(r, 60));
    expect(side.asked.length).toBeGreaterThan(1);
    finish({ done: true });
    expect(await acting).toBe("key 0");
    expect(main.aborted()).toBeUndefined();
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
    expect(v.run ? "" : v.refused).toContain("starts the ABAP Debugger");
  });
});
