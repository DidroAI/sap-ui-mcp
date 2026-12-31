// The classic ABAP Debugger (/hset debugger=classic, live, ECC, 2026-12-07): program SAPMSSY3 in the debugged
// session's own window, which answers scripting while the program is stopped. The same allowlist as the new
// debugger where the keys are the same; its own fields for the place, the source and the variables. It is never
// exclusive: a step or Enter may commit the program's database work, so with writes off the agent only reads it.
import { describe, expect, setSystemTime, test } from "bun:test";
import { decide, policyFromEnv } from "../../../src/guard/guard.js";
import { type Action, ActionError } from "../../../src/core/types.js";
import { assessDebugger, debuggerPosition, isDebugger, sourceAround } from "../../../src/surfaces/sapgui/debugger.js";
import type { Control, Screen, SessionsFacts, Transport } from "../../../src/surfaces/sapgui/facts.js";
import { holdingDebugger, OWN_MS, sapguiSurface } from "../../../src/surfaces/sapgui/index.js";
import { screen as fixture } from "./fixtures.js";

const VA03 = "/app/con[0]/ses[0]";
const SRC = ["  IF FCODE = 'SUCH'.", "    PERFORM VBAK-VBELN_ERMITTELN(SAPFV45K).", "  ENDIF.", "ENDMODULE."];

const field = (id: string, value: string, changeable = false, more: Partial<Control> = {}): Control => ({
  id,
  type: "GuiTextField",
  name: id.replace(/^.*\/(txt|box)/, "").replace(/\[\d+,\d+\]$/, ""),
  text: value,
  changeable,
  ...more,
});
const button = (id: string, tip: string, text = ""): Control => ({ id, type: "GuiButton", name: id.replace(/^.*\/btn/, ""), text, tip, changeable: true });
const box = (id: string, text: string): Control => ({ id, type: "GuiBox", name: id.replace(/^.*\/box/, ""), text });

function classic(screenNo: "131" | "121", opts: { first?: number; current?: number; value?: { text: string; modified?: boolean } } = {}): Screen {
  const { first = 8, current = 1 } = opts;
  const sub = `wnd[0]/usr/sub:SAPMSSY3:0${screenNo}`;
  const rows = SRC.flatMap((line, r) => [field(`${sub}/txtABDBG-ACTUAL[${r},0]`, "", false, { icon: r === current ? "B_ARRI" : "B_SPCE" }), field(`${sub}/txtABDBG-CURRLINE[${r},6]`, line)]);
  const place =
    screenNo === "131"
      ? [field("wnd[0]/usr/txtABDBG-REPID", "SAPMV45A"), field("wnd[0]/usr/txtABDBG-SREPID", "MV45AI0V_VBAK-VBELN_ERM"), field("wnd[0]/usr/txtABDBG-FLINE", String(first), true), field("wnd[0]/usr/txtABDBG-SRCOFFSET", "", true), box("wnd[0]/usr/boxABDBG-EVENT", "MODULE (PAI) VBAK-VBELN_ERM")]
      : [field("wnd[0]/usr/txtABDBG-DYNAME", "SAPMV45A"), field("wnd[0]/usr/txtABDBG-DYNUMB", "0102"), box("wnd[0]/usr/boxABDBG-DEVENT", "PAI")];
  const value = opts.value
    ? [field("wnd[0]/usr/txtABDBG-V1VALUE", opts.value.text, true, opts.value.modified === undefined ? {} : { modified: opts.value.modified }), button("wnd[0]/usr/btnB_REP_1", "Change content")]
    : [field("wnd[0]/usr/txtABDBG-V1VALUE", "")];
  return {
    transaction: "VA03",
    program: "SAPMSSY3",
    screen: screenNo,
    language: "EN",
    activeWindow: "wnd[0]",
    windows: [
      {
        id: "wnd[0]",
        title: "Classic ABAP Debugger",
        controls: [
          { id: "wnd[0]/tbar[0]/okcd", type: "GuiOkCodeField", name: "okcd", text: "", changeable: true },
          button("wnd[0]/tbar[0]/btn[15]", "Exit   (Shift+F3)", "Exit"),
          button("wnd[0]/tbar[1]/btn[5]", "Single Step   (F5)"),
          button("wnd[0]/tbar[1]/btn[6]", "Execute   (F6)"),
          button("wnd[0]/tbar[1]/btn[8]", "Run (to Cursor)   (F8)"),
          button("wnd[0]/usr/btnB_BREAKPOINTS", "", "Breakpoints"),
          button("wnd[0]/usr/btnB_POSI", "Display current statement"),
          button("wnd[0]/usr/btnPLUSBUTTON", "Next line"),
          ...place,
          ...rows,
          field("wnd[0]/usr/txtABDBG-VNAME1", opts.value ? "VBAK-VBELN" : "", true),
          ...value,
          field("wnd[0]/usr/txtABDBG-VNAME2", "", true),
        ],
      },
    ],
  };
}

const OFF = policyFromEnv({ SAP_WRITE: "off" });
const ON = policyFromEnv({ SAP_WRITE: "on" });
const judged = (action: Action, sc: Screen = classic("131"), own = true) => assessDebugger(sc, action, typeof action.id === "string" ? sc.windows[0]?.controls.find((c) => c.id === action.id) : undefined, own);
const refusal = (action: Action, sc: Screen = classic("131")) => {
  try {
    judged(action, sc);
  } catch (e) {
    expect(e).toBeInstanceOf(ActionError);
    return (e as Error).message;
  }
  throw new Error(`not refused: ${JSON.stringify(action)}`);
};

describe("classic ABAP Debugger: the place and the source", () => {
  test("it is the debugger", () => {
    expect(isDebugger(classic("131"))).toBe(true);
    expect(isDebugger(fixture("va03"))).toBe(false);
  });

  test("ABAP code (screen 131): program, include, line (first row shown + the arrow's row), event; the rows around it", () => {
    const sc = classic("131", { first: 15, current: 1 });
    expect(debuggerPosition(sc)).toEqual({ classic: true, program: "SAPMV45A", include: "MV45AI0V_VBAK-VBELN_ERM", line: "16", event: "MODULE (PAI) VBAK-VBELN_ERM" });
    expect(sourceAround(sc, "16", 1)).toEqual(["  15:   IF FCODE = 'SUCH'.", "> 16:     PERFORM VBAK-VBELN_ERMITTELN(SAPFV45K).", "  17:   ENDIF."]);
  });

  test("a screen's flow logic (screen 121): program, screen, event; rows without numbers", () => {
    const sc = classic("121", { current: 0 });
    expect(debuggerPosition(sc)).toEqual({ classic: true, program: "SAPMV45A", screen: "0102", event: "PAI" });
    expect(sourceAround(sc, undefined, 1)).toEqual([">   IF FCODE = 'SUCH'.", "      PERFORM VBAK-VBELN_ERMITTELN(SAPFV45K)."]);
  });
});

describe("classic ABAP Debugger: the allowlist", () => {
  test("F5, F6, F7, F8, their buttons and Enter: refused with writes off (not exclusive: a step may commit), the agent's stop or not; run with writes on", () => {
    for (const action of [{ do: "key", key: 5 }, { do: "key", key: "F6" }, { do: "key", key: 7 }, { do: "key", key: 8 }, { do: "press", id: "wnd[0]/tbar[1]/btn[8]" }, { do: "press", id: "wnd[0]/tbar[1]/btn[5]" }, { do: "key", key: 0 }] as Action[]) {
      for (const own of [true, false]) {
        const a = judged(action, classic("131"), own);
        expect(a.risk).toBe("commit");
        const off = decide(OFF, action, a);
        expect(off.run).toBe(false);
        expect(off.run ? "" : off.refused).toContain("not exclusive");
        expect(off.run ? "" : off.refused).toContain("The user steps it");
        expect(decide(ON, action, a).run).toBe(true);
      }
    }
  });

  test("a field name is typed in SAP GUI only; the buttons that move the source and scroll go to SAP: judged a write (never exclusive)", () => {
    expect(judged({ do: "set", id: "wnd[0]/usr/txtABDBG-VNAME2", value: "VBAP-POSNR" }).risk).toBe("read");
    for (const action of [{ do: "press", id: "wnd[0]/usr/btnB_POSI" }, { do: "press", id: "wnd[0]/usr/btnPLUSBUTTON" }, { do: "scroll", to: "next" }] as Action[]) {
      const a = judged(action);
      expect([action, a.risk]).toEqual([action, "commit"]);
      expect(a.refusal).toBeDefined();
    }
    // A value shown, not typed into: Enter is not refused for typed input (only as a roundtrip that may commit).
    expect(judged({ do: "key", key: 0 }, classic("131", { value: { text: "0000005000", modified: false } })).refusal).toBeDefined();
  });

  test("a value typed into (or not known to be untouched), its Change button, breakpoints, Exit, the command field: refused", () => {
    expect(refusal({ do: "key", key: 0 }, classic("131", { value: { text: "0000005001", modified: true } }))).toContain("would put it into the stopped program");
    expect(refusal({ do: "key", key: 0 }, classic("131", { value: { text: "0000005000" } }))).toContain("would put it into the stopped program");
    const shown = classic("131", { value: { text: "0000005000", modified: false } });
    expect(refusal({ do: "set", id: "wnd[0]/usr/txtABDBG-V1VALUE", value: "1" }, shown)).toContain("refused in the ABAP Debugger");
    expect(refusal({ do: "press", id: "wnd[0]/usr/btnB_REP_1" }, shown)).toContain("refused in the ABAP Debugger");
    for (const action of [{ do: "press", id: "wnd[0]/usr/btnB_BREAKPOINTS" }, { do: "press", id: "wnd[0]/tbar[0]/btn[15]" }, { do: "key", key: 15 }, { do: "okcode", value: "/n" }, { do: "set", id: "wnd[0]/tbar[0]/okcd", value: "/h" }] as Action[])
      expect(refusal(action)).toContain("refused");
  });
});

/** A host whose VA03 session shows `now()`; acts are recorded and change what it shows. */
function host(now: () => Screen, onAct: (action: Record<string, unknown>) => void, facts?: () => SessionsFacts) {
  const acts: Record<string, unknown>[] = [];
  const t: Transport = {
    async request<T>(op: string, params: Record<string, unknown> = {}) {
      if (op === "screen") return now() as T;
      if (op === "act") {
        acts.push(params.action as Record<string, unknown>);
        onAct(params.action as Record<string, unknown>);
        return { done: true } as T;
      }
      if (op === "sessions" && facts) return facts() as T;
      return {} as T;
    },
    close() {},
  };
  return { t, acts };
}

describe("classic ABAP Debugger: stepping", () => {
  test("the agent's Enter stops there; F5 answers with the new place; F8 runs on and leaves; a later stop is the user's", async () => {
    let shown: Screen = fixture("va03");
    let line = 1;
    const side = host(() => shown, () => {});
    const main = host(
      () => shown,
      (a) => {
        if (a.do === "key" && a.key === 0) shown = classic("131", { first: 15, current: line });
        else if (a.do === "key" && a.key === 5) shown = classic("131", { first: 15, current: ++line });
        else if (a.do === "key" && a.key === 8) shown = fixture("va03");
      },
    );
    const s = sapguiSurface({}, { platform: "win32", transport: main.t, watchTransport: side.t, watchMs: { first: 5, every: 5 } });
    const d = await s.open({ id: `sapgui:${VA03}`, surface: "sapgui", where: "t" });
    await d.act({ do: "key", key: 0 });
    await d.look({ compact: true });
    // The agent's own step stopped here: with writes on it may move it on; with writes off nobody but the user.
    const f5 = await d.assess({ do: "key", key: 5 });
    expect(decide(ON, { do: "key", key: 5 }, f5).run).toBe(true);
    expect(decide(OFF, { do: "key", key: 5 }, f5).run).toBe(false);
    const note = await d.act({ do: "key", key: 5 });
    expect(note).toStartWith("Single Step (F5): stopped at SAPMV45A include MV45AI0V_VBAK-VBELN_ERM, line 17 (MODULE (PAI) VBAK-VBELN_ERM)");
    expect(note).toContain("> 17:   ENDIF.");
    const f8 = await d.act({ do: "key", key: 8 });
    expect(f8).toStartWith("Continue (F8): the program ran on and left the debugger");
    expect(main.acts).toEqual([
      { do: "key", key: 0 },
      { do: "key", key: 5 },
      { do: "key", key: 8 },
    ]);
    // The second host never had to watch: the classic debugger answers at once.
    expect(side.acts).toEqual([]);
    // The user stops it again (their own Enter): that stop is theirs.
    shown = classic("131");
    await d.look({ compact: true });
    expect((await d.assess({ do: "key", key: 8 })).risk).toBe("commit");
  });

  test("a stop found with no action of the server before it is the user's", async () => {
    const main = host(() => classic("121"), () => {});
    const d = await sapguiSurface({}, { platform: "win32", transport: main.t }).open({ id: `sapgui:${VA03}`, surface: "sapgui", where: "t" });
    expect((await d.assess({ do: "key", key: 5 })).risk).toBe("commit");
    expect((await d.assess({ do: "set", id: "wnd[0]/usr/txtABDBG-VNAME2", value: "SY-UCOMM" })).risk).toBe("read");
  });

  test("sap_sessions names it, and it holds no other session", async () => {
    const facts: SessionsFacts = {
      active: VA03,
      connections: [
        {
          id: "/app/con[0]",
          description: "ECC",
          disabledByServer: false,
          sessions: [{ id: VA03, busy: false, transaction: "VA03", program: "SAPMSSY3", sessionNumber: 1, debugger: { classic: true, session: 1, program: "SAPMV45A", include: "MV45AI0V_VBAK-VBELN_ERM", line: "16", event: "MODULE (PAI) VBAK-VBELN_ERM" } }],
          stopped: [{ id: "/app/con[0]/ses[1]" }],
        },
      ],
    };
    expect(holdingDebugger(facts.connections[0] as SessionsFacts["connections"][number])).toBeUndefined();
    const main = host(() => classic("131"), () => {}, () => facts);
    const list = await sapguiSurface({}, { platform: "win32", transport: main.t }).discover();
    expect(list.find((x) => x.id === `sapgui:${VA03}`)?.title).toBe("Classic ABAP Debugger, stopped at SAPMV45A include MV45AI0V_VBAK-VBELN_ERM, line 16 (MODULE (PAI) VBAK-VBELN_ERM)");
    expect(list.find((x) => x.id === "sapgui:/app/con[0]/ses[1]")?.title).toBe("(does not answer)");
  });
});

describe("classic ABAP Debugger: review fixes", () => {
  test("a step is refused while a value field holds typed input (or is not known to be untouched)", () => {
    for (const value of [{ text: "0000005001", modified: true }, { text: "0000005000" }])
      for (const action of [{ do: "key", key: 5 }, { do: "key", key: 8 }, { do: "press", id: "wnd[0]/tbar[1]/btn[8]" }] as Action[])
        expect(refusal(action, classic("131", { value }))).toContain("holds input");
    expect(judged({ do: "key", key: 5 }, classic("131", { value: { text: "0000005000", modified: false } })).risk).toBe("commit");
  });

  test("its texts name its own fields, not the new debugger's tabs and Variables table", () => {
    const theirs = judged({ do: "key", key: 8 }, classic("131"), false);
    expect(theirs.refusal).toContain("classic");
    expect(theirs.refusal).not.toContain("Variables table");
    const refused = refusal({ do: "press", id: "wnd[0]/usr/btnB_BREAKPOINTS" });
    expect(refused).toContain("classic ABAP Debugger");
    expect(refused).toContain("ABDBG-VNAME1");
    expect(refused).not.toContain("tabs");
    expect(refused).not.toContain("Exit (Application continues running)");
  });

  /** The agent's Enter in VA03 stops in the classic debugger at line 16; `shown` is what the window shows next. */
  async function stopped(env: Record<string, string> = {}) {
    const state = { shown: fixture("va03") as Screen };
    const main = host(
      () => state.shown,
      (a) => {
        if (a.do === "key" && a.key === 0 && state.shown.program !== "SAPMSSY3") state.shown = classic("131", { first: 15, current: 1 });
      },
    );
    const d = await sapguiSurface(env, { platform: "win32", transport: main.t, watchTransport: host(() => state.shown, () => {}).t }).open({ id: `sapgui:${VA03}`, surface: "sapgui", where: "t" });
    await d.look({ compact: true });
    await d.act({ do: "key", key: 0 });
    return { d, state };
  }

  test("the agent's own stop is said once, with what it may do there", async () => {
    const { d } = await stopped();
    const first = await d.look({ compact: true });
    expect(first).toStartWith("The step stopped at a breakpoint: this session shows the classic ABAP Debugger, at SAPMV45A include MV45AI0V_VBAK-VBELN_ERM, line 16");
    expect(first).toContain("F5 step");
    expect(first).toContain("F8 continue to the next breakpoint");
    expect(await d.look({ compact: true })).not.toContain("The step stopped at a breakpoint");
  });

  test("with writes off the stop is said as the user's to step: the agent only reads it", async () => {
    const { d } = await stopped({ SAP_WRITE: "off" });
    const first = await d.look({ compact: true });
    expect(first).toStartWith("The step stopped at a breakpoint: this session shows the classic ABAP Debugger");
    expect(first).toContain("not exclusive");
    expect(first).not.toContain("F5 step");
    const a = await d.assess({ do: "key", key: 5 });
    expect(decide(OFF, { do: "key", key: 5 }, a).run).toBe(false);
  });

  test("a stop at a place the agent did not step to is the user's", async () => {
    const { d, state } = await stopped();
    await d.look({ compact: true });
    // The user pressed F5 twice in their window.
    state.shown = classic("131", { first: 15, current: 3 });
    await d.look({ compact: true });
    expect((await d.assess({ do: "key", key: 8 })).risk).toBe("commit");
  });

  test("the same place, not seen for longer than OWN_MS (the user moved it on, then their Save stopped there again): the user's", async () => {
    const { d } = await stopped();
    await d.look({ compact: true });
    setSystemTime(new Date(Date.now() + OWN_MS + 1000));
    try {
      await d.look({ compact: true });
      const a = await d.assess({ do: "key", key: 8 });
      expect(a.risk).toBe("commit");
      expect(decide(OFF, { do: "key", key: 8 }, a).run).toBe(false);
    } finally {
      setSystemTime();
    }
  });
});
