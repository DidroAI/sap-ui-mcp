// The agent steps through the ABAP Debugger (live, ECC, 2026-12-07): F5, F6, F7, F8, Exit with the program
// running on, tabs, scroll, a variable name to display; nothing else, whatever SAP_WRITE says.
import { describe, expect, setSystemTime, test } from "bun:test";
import { decide, policyFromEnv } from "../../src/core/guard.js";
import { type Action, ActionError } from "../../src/core/types.js";
import { assessDebugger, debuggerPosition, sourceAround } from "../../src/sapgui/debugger.js";
import type { Control, Screen, SessionsFacts, Transport } from "../../src/sapgui/facts.js";
import { HostError } from "../../src/sapgui/host.js";
import { OWN_MS, sapguiSurface, stoppedAt } from "../../src/sapgui/index.js";
import { screen as fixture } from "./fixtures.js";

const VA03 = "/app/con[0]/ses[0]";
const DBG = "/app/con[0]/ses[1]";
const INFO = "wnd[0]/usr/ssubTPDAMAIN:SAPLSTPDA_CARRIER:0100/subSUB_PRG_INFO:SAPLSTPDA_CARRIER:0501/";
const VARS = "wnd[0]/usr/ssubTPDAMAIN:SAPLSTPDA_CARRIER:0100/tabsTAB_MAIN/tabpMAIN_TAB_STACK/ssubDOWN:SAPLSTPDA_TOOL_QUICK_VARS:0100/tblSAPLSTPDA_TOOL_QUICK_VARSTC_QUICK_VARS_1";
const TABS = "wnd[0]/usr/ssubTPDAMAIN:SAPLSTPDA_CARRIER:0100/tabsTAB_MAIN";
const EDITOR = "wnd[0]/usr/ssubTPDAMAIN:SAPLSTPDA_CARRIER:0100/tabsTAB_MAIN/tabpMAIN_TAB_STACK/ssubLEFT:SAPLSTPDA_TOOL_EDITOR_AB4:0100/cntlSAPLSTPDA_TOOL_EDITOR_AB4/shellcont/shell";
const SOURCE = ["MODULE beleg_lesen.", "", "  IF i_vbakkom IS INITIAL.", "    PERFORM beleg_lesen.", "  ELSE.", "    PERFORM beleg_aus_container.", "  ENDIF."];

const text = (id: string, value: string, changeable = false): Control => ({ id, type: "GuiTextField", name: id.replace(/^.*\/txt/, "").replace(/\[\d+,\d+\]$/, ""), text: value, changeable });

/** The debugger stopped in ABAP code (subscreen 0501), at `line` of include MV45AI0B; `extra` controls added. */
function debuggerScreen(line = 19, extra: Control[] = []): Screen {
  return {
    transaction: "S000",
    program: "RSTPDAMAIN",
    screen: "100",
    language: "EN",
    activeWindow: "wnd[0]",
    windows: [
      {
        id: "wnd[0]",
        title: "ABAP Debugger(1)  (Exclusive)",
        controls: [
          { id: "wnd[0]/tbar[0]/okcd", type: "GuiOkCodeField", name: "okcd", text: "", changeable: true },
          { id: "wnd[0]/tbar[0]/btn[0]", type: "GuiButton", name: "btn[0]", text: "", tip: "Confirm   (Enter)", changeable: true },
          { id: "wnd[0]/tbar[0]/btn[15]", type: "GuiButton", name: "btn[15]", text: "Exit Debugger and Application", tip: "Exit Debugger and Application   (Shift+F3)", changeable: true },
          { id: "wnd[0]/tbar[1]/btn[8]", type: "GuiButton", name: "btn[8]", text: "", tip: "Continue   (F8)", changeable: true },
          { id: "wnd[0]/tbar[1]/btn[5]", type: "GuiButton", name: "btn[5]", text: "", tip: "Single Step   (F5)", changeable: true },
          text(`${INFO}txtPROGRAM_INFO-PROGRAM`, "SAPMV45A"),
          text(`${INFO}txtPROGRAM_INFO-INCLUDE`, "MV45AI0B"),
          text(`${INFO}txtPROGRAM_INFO-LINE`, String(line)),
          text(`${INFO}txtPROGRAM_INFO-EVENTTYPE`, "MODULE (PAI)"),
          text(`${INFO}txtPROGRAM_INFO-EVENTNAME`, "BELEG_LESEN"),
          text("wnd[0]/usr/ssubTPDAMAIN:SAPLSTPDA_CARRIER:0100/subSUB_SYST:SAPLSTPDA_CARRIER:0700/txtDISPLAY_SY_SUBRC_TEXT", "SY-SUBRC", true),
          { id: TABS, type: "GuiTabStrip", name: "TAB_MAIN" },
          { id: `${TABS}/tabpMAIN_TAB_STACK`, type: "GuiTab", name: "MAIN_TAB_STACK", text: "Standard" },
          { id: `${TABS}/tabpMAIN_TAB_BP`, type: "GuiTab", name: "MAIN_TAB_BP", text: "Break./Watchpoints" },
          { id: `${TABS}/tabpMAIN_TAB_SCRIPT`, type: "GuiTab", name: "MAIN_TAB_SCRIPT", text: "Script" },
          { id: EDITOR, type: "GuiShell", sub: "AbapEditor", name: "shell", editor: { lineCount: 40, first: 17, last: 23, cursorLine: line, cursorCol: 1, lines: SOURCE } },
          { id: VARS, type: "GuiTableControl", name: "TC_QUICK_VARS_1", rowCount: 2, visibleRowCount: 2, columns: ["Status", "Variable", "ValType", "Val.", "", "Hexadecimal Value"] },
          text(`${VARS}/txtDYNP_VARS-WA_QUICK_VAR_LINE_1-VARNAME[1,0]`, "", true),
          text(`${VARS}/txtDYNP_VARS-WA_QUICK_VAR_LINE_1-VARVALUE[3,0]`, ""),
          { id: `${VARS}/btnDYNP_VARS-WA_QUICK_VAR_LINE_1-ACTION1[4,0]`, type: "GuiButton", name: "DYNP_VARS-WA_QUICK_VAR_LINE_1-ACTION1", text: "", changeable: true },
          ...extra,
        ],
      },
    ],
  };
}

/** Menu entries are not in the read: the host describes them on asking. */
const MENUS: Record<string, string> = {
  "wnd[0]/mbar/menu[0]/menu[3]": "Continue",
  "wnd[0]/mbar/menu[0]/menu[6]": "Goto statement",
  "wnd[0]/mbar/menu[0]/menu[11]": "Exit (Close Application)",
  "wnd[0]/mbar/menu[0]/menu[12]": "Exit (Application continues running)",
  "wnd[0]/mbar/menu[3]/menu[3]": "Create breakpoint",
};
const menu = (id: string): Control => ({ id, type: "GuiMenu", name: id.replace(/^.*\//, ""), text: MENUS[id] ?? "" });

/** VA03 waits in the debugger, which stands at `line`. */
const held = (line = "19"): SessionsFacts => ({
  active: DBG,
  connections: [
    {
      id: "/app/con[0]",
      description: "ECC",
      disabledByServer: false,
      sessions: [{ id: DBG, busy: false, transaction: "S000", program: "RSTPDAMAIN", sessionNumber: 2, debugger: { session: 1, program: "SAPMV45A", include: "MV45AI0B", line, event: "MODULE (PAI) BELEG_LESEN" } }],
      stopped: [{ id: VA03 }],
    },
  ],
});
/** The program ran to the end of its step: VA03 answers, the debugger does not (it stays open, idle). */
const ENDED: SessionsFacts = {
  active: VA03,
  connections: [{ id: "/app/con[0]", description: "ECC", disabledByServer: false, sessions: [{ id: VA03, busy: false, transaction: "VA03", program: "SAPMV45A", sessionNumber: 1 }], stopped: [{ id: DBG }] }],
};
/** While F8 runs nothing answers: the debugged session and the debugger. */
const RUNNING: SessionsFacts = { active: "", connections: [{ id: "/app/con[0]", description: "ECC", disabledByServer: false, sessions: [], stopped: [{ id: VA03 }, { id: DBG }] }] };

function host(answer: (op: string, params: Record<string, unknown>) => Promise<unknown>) {
  const asked: { op: string; params: Record<string, unknown> }[] = [];
  let aborted: Error | undefined;
  let fail: ((e: Error) => void) | undefined;
  const t: Transport = {
    request<T>(op: string, params: Record<string, unknown> = {}) {
      asked.push({ op, params });
      return new Promise<T>((resolve, reject) => {
        fail = reject;
        answer(op, params).then((v) => resolve(v as T), reject);
      });
    },
    close() {},
    abort(e) {
      aborted = e;
      fail?.(e);
    },
  };
  return { t, asked, acts: (session = DBG) => asked.filter((a) => a.op === "act" && a.params.session === session).map((a) => a.params.action), aborted: () => aborted };
}
const never = () => new Promise<never>(() => {});

/**
 * A surface whose VA03 step stopped at a breakpoint the server watched (so the stop is the agent's own), with the
 * debugger answering `screenOf()` and acts answered by `act`.
 */
async function stoppedByAgent(act: (action: Record<string, unknown>) => Promise<unknown>, side: () => SessionsFacts, screenOf: () => Screen = () => debuggerScreen()) {
  let stoppedYet = false;
  const main = host(async (op, p) => {
    if (op === "screen") return p.session === VA03 ? fixture("va03") : screenOf();
    if (op === "describe") return { found: true, control: menu(String(p.control)) };
    if (op === "info") return { id: p.session, busy: false, sessionNumber: p.session === VA03 ? 1 : 2 };
    if (op === "act" && p.session === VA03) return never();
    if (op === "act") return act(p.action as Record<string, unknown>);
    if (op === "sessions") return side();
    return {};
  });
  const sideHost = host(async () => (stoppedYet ? side() : held()));
  const s = sapguiSurface({}, { platform: "win32", transport: main.t, watchTransport: sideHost.t, watchMs: { first: 5, every: 5 } });
  const va03 = await s.open({ id: `sapgui:${VA03}`, surface: "sapgui", where: "t" });
  const e = await va03.act({ do: "key", key: 0 }).catch((x: unknown) => x);
  expect((e as Error).message).toStartWith("The step stopped at a breakpoint");
  expect((e as Error).message).toContain("F5 step");
  stoppedYet = true;
  const dbg = await s.open({ id: `sapgui:${DBG}`, surface: "sapgui", where: "t" });
  return { s, main, side: sideHost, dbg };
}

const OFF = policyFromEnv({ SAP_WRITE: "off" });
const ON = policyFromEnv({ SAP_WRITE: "on" });
const judged = (action: Action, own = true, extra: Control[] = [], target?: Control) => {
  const sc = debuggerScreen(19, extra);
  const t = target ?? (typeof action.id === "string" ? sc.windows[0]?.controls.find((c) => c.id === action.id) ?? (MENUS[action.id] !== undefined ? menu(action.id) : undefined) : undefined);
  return assessDebugger(sc, action, t, own);
};
const refused = (action: Action, extra: Control[] = []) => {
  const e = (() => {
    try {
      judged(action, true, extra);
      return undefined;
    } catch (x) {
      return x;
    }
  })();
  expect(e).toBeInstanceOf(ActionError);
  return (e as Error).message;
};

describe("ABAP Debugger: the allowlist (assess, decide)", () => {
  test("F5, F6, F7, F8, their buttons and Exit with the program running on move the agent's own stop, under on and off", () => {
    const moves: Action[] = [
      { do: "key", key: 5 },
      { do: "key", key: "F6" },
      { do: "key", key: "F7" },
      { do: "key", key: 8 },
      { do: "press", id: "wnd[0]/tbar[1]/btn[8]" },
      { do: "press", id: "wnd[0]/tbar[1]/btn[5]" },
      { do: "select", id: "wnd[0]/mbar/menu[0]/menu[12]" },
    ];
    for (const action of moves) {
      const a = judged(action);
      expect(a.risk).toBe("navigate");
      expect(decide(OFF, action, a).run).toBe(true);
      expect(decide(ON, action, a).run).toBe(true);
    }
  });

  test("a stop the server did not cause is the user's: moving it is judged a write, refused with writes off", () => {
    const action: Action = { do: "key", key: 8 };
    const a = judged(action, false);
    expect(a.risk).toBe("commit");
    expect(a.reason).toContain("did not send");
    expect(a.instead).toBeDefined();
    const off = decide(OFF, action, a);
    expect(off.run).toBe(false);
    expect(off.run ? "" : off.refused).toContain("writes are off");
    // Said as the user's step to move on, not as a document to save or leave with /n (refused in the debugger).
    for (const again of [false, true]) {
      const shown = decide(OFF, action, a, again, false, "window") as { refused: string };
      expect(shown.refused).toContain("The user steps or continues it");
      expect(shown.refused).not.toContain("/n");
    }
    expect(decide(ON, action, a).run).toBe(true);
  });

  test("tabs, scroll, the cursor, a variable name and Enter only display: they run with writes off", () => {
    const reads: Action[] = [
      { do: "select", id: `${TABS}/tabpMAIN_TAB_BP` },
      { do: "press", id: `${TABS}/tabpMAIN_TAB_STACK` },
      { do: "scroll", id: EDITOR, to: "next" },
      { do: "focus", id: `${VARS}/txtDYNP_VARS-WA_QUICK_VAR_LINE_1-VARVALUE[3,0]` },
      { do: "set", id: `${VARS}/txtDYNP_VARS-WA_QUICK_VAR_LINE_1-VARNAME[1,0]`, value: "VBAK-VBELN" },
      { do: "set", id: VARS, row: 0, col: "Variable", value: "LT_ITEMS[1]-MATNR" },
      { do: "set", id: VARS, row: 0, col: "VARNAME", value: "(SAPMV45A)XVBAK" },
      { do: "key", key: "Enter" },
      { do: "press", id: "wnd[0]/tbar[0]/btn[0]" },
      { do: "key", key: "Tab" },
    ];
    for (const action of reads) {
      const a = judged(action, false);
      expect(a.risk).toBe("read");
      expect(decide(OFF, action, a).run).toBe(true);
    }
  });

  test("changing a value, jumps, breakpoints, the Script tab, ending the program and the command field are refused, whatever SAP_WRITE says", () => {
    const cases: [Action, string][] = [
      [{ do: "set", id: `${VARS}/txtDYNP_VARS-WA_QUICK_VAR_LINE_1-VARVALUE[3,0]`, value: "0000004711" }, "VARVALUE"],
      [{ do: "set", id: VARS, row: 0, col: "Val.", value: "1" }, "VARVALUE"],
      [{ do: "press", id: `${VARS}/btnDYNP_VARS-WA_QUICK_VAR_LINE_1-ACTION1[4,0]` }, "Button"],
      [{ do: "select", id: "wnd[0]/mbar/menu[0]/menu[6]" }, "Goto statement"],
      [{ do: "select", id: "wnd[0]/mbar/menu[3]/menu[3]" }, "Create breakpoint"],
      [{ do: "select", id: "wnd[0]/mbar/menu[0]/menu[11]" }, "Exit (Close Application)"],
      [{ do: "press", id: "wnd[0]/tbar[0]/btn[15]" }, "Exit Debugger and Application"],
      [{ do: "key", key: "Shift+F3" }, "Key Shift+F3"],
      [{ do: "key", key: "F3" }, "Key F3"],
      [{ do: "select", id: `${TABS}/tabpMAIN_TAB_SCRIPT` }, "Script tab"],
      [{ do: "okcode", value: "/n" }, '"okcode"'],
      [{ do: "set", id: "wnd[0]/tbar[0]/okcd", value: "/h" }, "okcd"],
      [{ do: "dblclick", id: EDITOR }, '"dblclick"'],
    ];
    for (const [action, what] of cases) {
      const m = refused(action);
      expect(m).toContain(what);
      expect(m).toContain("F5 (step)");
    }
    // Not a name: no spaces, no method call.
    expect(refused({ do: "set", id: `${VARS}/txtDYNP_VARS-WA_QUICK_VAR_LINE_1-VARNAME[1,0]`, value: "lo_order->save( )" })).toContain("not a variable name");
  });

  test("Enter and the steps are refused while a value is open for change (the roundtrip would put the new value into the program)", () => {
    const open = text(`${VARS}/txtDYNP_VARS-WA_QUICK_VAR_LINE_2-VARVALUE[3,1]`, "0000005000", true);
    expect(refused({ do: "key", key: 0 }, [open])).toContain("VARVALUE[3,1] holds input");
    expect(refused({ do: "press", id: "wnd[0]/tbar[0]/btn[0]" }, [open])).toContain("holds input");
    // A step is a roundtrip too: refused on the agent's own stop, under on and off alike.
    for (const action of [{ do: "key", key: 5 }, { do: "key", key: 8 }, { do: "press", id: "wnd[0]/tbar[1]/btn[8]" }] as Action[]) expect(refused(action, [open])).toContain("holds input");
  });

  test("a popup of the debugger is the user's", () => {
    const sc = { ...debuggerScreen(), activeWindow: "wnd[1]" };
    expect(() => assessDebugger(sc, { do: "key", key: 5 }, undefined, true)).toThrow("popup");
  });

  test("the position: ABAP code (include, event) or a screen's flow logic, and the source around the line", () => {
    const at = debuggerPosition(debuggerScreen(19));
    expect(at).toEqual({ session: 1, program: "SAPMV45A", include: "MV45AI0B", line: "19", event: "MODULE (PAI) BELEG_LESEN" });
    expect(stoppedAt(at)).toBe("SAPMV45A include MV45AI0B, line 19 (MODULE (PAI) BELEG_LESEN)");
    expect(sourceAround(debuggerScreen(19), "19", 2)).toEqual(["  17: MODULE beleg_lesen.", "  18:", "> 19:   IF i_vbakkom IS INITIAL.", "  20:     PERFORM beleg_lesen.", "  21:   ELSE."]);
    expect(sourceAround(debuggerScreen(19), "40")).toEqual([]);
    const flow = "wnd[0]/usr/ssubTPDAMAIN:SAPLSTPDA_CARRIER:0100/subSUB_PRG_INFO:SAPLSTPDA_CARRIER:0502/";
    const dynpro: Screen = { ...debuggerScreen(), windows: [{ id: "wnd[0]", title: "ABAP Debugger(1)", controls: [text(`${flow}txtDYNPRO_INFO-PROGRAM`, "SAPMV45A"), text(`${flow}txtDYNPRO_INFO-DYNPNR`, "0102"), text(`${flow}txtDYNPRO_INFO-DYNPLINE`, "19"), text(`${flow}txtDYNPRO_INFO-DYNPEVENT`, "PAI")] }] };
    expect(stoppedAt(debuggerPosition(dynpro))).toBe("SAPMV45A screen 0102, line 19 (PAI)");
  });
});

describe("ABAP Debugger: stepping", () => {
  test("a step answers with the new place and the source around it", async () => {
    let line = 19;
    const { dbg, main, side } = await stoppedByAgent(
      async () => {
        line = 20;
        return { done: true };
      },
      () => held(String(line)),
      () => debuggerScreen(line),
    );
    expect((await dbg.assess({ do: "key", key: "F5" })).risk).toBe("navigate");
    const stopped = main.aborted();
    const note = await dbg.act({ do: "key", key: "F5" });
    expect(note).toStartWith("Single Step (F5): stopped at SAPMV45A include MV45AI0B, line 20 (MODULE (PAI) BELEG_LESEN)");
    expect(note).toContain("> 20:     PERFORM beleg_lesen.");
    expect(main.acts().at(-1)).toEqual({ do: "key", key: 5 });
    // Only the VA03 step that hit the breakpoint was given up: the step answered.
    expect(main.aborted()).toBe(stopped);
    expect(side.asked.length).toBeGreaterThan(0);
  });

  test("F8 to the end: the debugged session answers again, the stuck host is stopped, the idle debugger is said", async () => {
    let phase: "running" | "ended" = "running";
    const { s, dbg, main } = await stoppedByAgent(never, () => (phase === "running" ? RUNNING : ENDED));
    setTimeout(() => (phase = "ended"), 30);
    const e = await dbg.act({ do: "key", key: 8 }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ActionError);
    const m = (e as Error).message;
    expect(m).toStartWith("Continue (F8): the program ran to the end of its step");
    expect(m).toContain(`"sapgui:${VA03}" answers again`);
    expect(m).toContain("idle");
    expect(main.aborted()?.message).toContain("watched to its end");
    // The sessions list and a look at the debugger say it is idle, not that it holds a session.
    const list = await s.discover();
    expect(list.find((x) => x.id === `sapgui:${DBG}`)?.title).toContain("idle");
  });

  test("a look at an idle debugger says so", async () => {
    let phase: "running" | "ended" = "running";
    let stopped = false;
    const main = host(async (op, p) => {
      if (op === "screen" && p.session === DBG && stopped) throw new HostError("STOPPED: ||");
      if (op === "screen") return p.session === VA03 ? fixture("va03") : debuggerScreen();
      if (op === "info") return { id: p.session, busy: false, sessionNumber: p.session === VA03 ? 1 : 2 };
      if (op === "act") return never();
      return {};
    });
    const side = host(async () => (phase === "running" ? held() : ENDED));
    const s = sapguiSurface({}, { platform: "win32", transport: main.t, watchTransport: side.t, watchMs: { first: 5, every: 5 } });
    await (await s.open({ id: `sapgui:${VA03}`, surface: "sapgui", where: "t" })).act({ do: "key", key: 0 }).catch(() => {});
    const dbg = await s.open({ id: `sapgui:${DBG}`, surface: "sapgui", where: "t" });
    phase = "ended";
    await dbg.act({ do: "key", key: 8 }).catch(() => {});
    stopped = true;
    const e = await dbg.look({ compact: true }).catch((x: unknown) => x);
    expect((e as Error).message).toStartWith("This ABAP Debugger is idle");
    expect((e as Error).message).toContain(`sapgui:${VA03}`);
  });

  test("Exit (Application continues running): the debugger closes, the answer points at the debugged session", async () => {
    const { dbg, main } = await stoppedByAgent(async () => ({ done: true }), () => ENDED);
    const e = await dbg.act({ do: "select", id: "wnd[0]/mbar/menu[0]/menu[12]" }).catch((x: unknown) => x);
    expect((e as Error).message).toStartWith("Exit (Application continues running): the debugger closed and the program runs on");
    expect(main.acts().at(-1)).toEqual({ do: "select", id: "wnd[0]/mbar/menu[0]/menu[12]" });
  });

  test("a variable name is typed, Enter displays it; refused actions never reach SAP GUI", async () => {
    const { dbg, main } = await stoppedByAgent(async () => ({ done: true }), () => held());
    await dbg.act({ do: "set", id: `${VARS}/txtDYNP_VARS-WA_QUICK_VAR_LINE_1-VARNAME[1,0]`, value: "VBAK-VBELN" });
    await dbg.act({ do: "key", key: 0 });
    expect(main.acts()).toEqual([
      { do: "set", id: `${VARS}/txtDYNP_VARS-WA_QUICK_VAR_LINE_1-VARNAME[1,0]`, value: "VBAK-VBELN" },
      { do: "key", key: 0 },
    ]);
    for (const action of [{ do: "select", id: "wnd[0]/mbar/menu[0]/menu[6]" }, { do: "press", id: "wnd[0]/tbar[0]/btn[15]" }, { do: "okcode", value: "/n" }, { do: "key", key: 15 }]) {
      await expect(dbg.assess(action)).rejects.toThrow("refused in the ABAP Debugger");
      await expect(dbg.act(action)).rejects.toThrow("refused in the ABAP Debugger");
    }
    expect(main.acts().length).toBe(2);
  });

  test("a stop the user caused: the driver judges F8 a write", async () => {
    const main = host(async (op) => (op === "screen" ? debuggerScreen() : { done: true }));
    const dbg = await sapguiSurface({}, { platform: "win32", transport: main.t }).open({ id: `sapgui:${DBG}`, surface: "sapgui", where: "t" });
    expect((await dbg.assess({ do: "key", key: 8 })).risk).toBe("commit");
    expect((await dbg.assess({ do: "select", id: `${TABS}/tabpMAIN_TAB_BP` })).risk).toBe("read");
  });

  test("once the debugged session answered (the user moved the stop on), the stop is no longer the agent's", async () => {
    let facts: SessionsFacts = held();
    const main = host(async (op, p) => {
      if (op === "sessions") return facts;
      if (op === "info") return { id: p.session, busy: false, sessionNumber: p.session === VA03 ? 1 : 2 };
      if (op === "screen") return p.session === VA03 ? fixture("va03") : debuggerScreen();
      if (op === "act" && p.session === VA03) return never();
      return { done: true };
    });
    const side = host(async () => held());
    const s = sapguiSurface({}, { platform: "win32", transport: main.t, watchTransport: side.t, watchMs: { first: 5, every: 5 } });
    await (await s.open({ id: `sapgui:${VA03}`, surface: "sapgui", where: "t" })).act({ do: "key", key: 0 }).catch(() => {});
    const dbg = await s.open({ id: `sapgui:${DBG}`, surface: "sapgui", where: "t" });
    expect((await dbg.assess({ do: "key", key: 8 })).risk).toBe("navigate");
    const con = held().connections[0] as SessionsFacts["connections"][number];
    facts = { active: VA03, connections: [{ ...con, sessions: [...con.sessions, { id: VA03, busy: false, sessionNumber: 1 }], stopped: [] }] };
    await s.discover();
    expect((await dbg.assess({ do: "key", key: 8 })).risk).toBe("commit");
  });
});

describe("ABAP Debugger: which stop is the agent's", () => {
  // Two sessions of one connection stopped at once: the user's (number 1, in "ABAP Debugger(1)") and the agent's
  // (number 2, in "ABAP Debugger(2)"). Only the debugger whose title names the agent's session is the agent's.
  const USER = "/app/con[0]/ses[0]";
  const AGENT = "/app/con[0]/ses[1]";
  const UDBG = "/app/con[0]/ses[2]";
  const ADBG = "/app/con[0]/ses[3]";
  const titled = (n: number): Screen => ({ ...debuggerScreen(), windows: [{ ...(debuggerScreen().windows[0] as Screen["windows"][number]), title: `ABAP Debugger(${n})  (Exclusive)` }] });
  const both: SessionsFacts = {
    active: UDBG,
    connections: [
      {
        id: "/app/con[0]",
        description: "ECC",
        disabledByServer: false,
        // The user's debugger comes first: the one a "first match" would take.
        sessions: [
          { id: UDBG, busy: false, transaction: "S000", program: "RSTPDAMAIN", sessionNumber: 3, debugger: { session: 1, program: "SAPMV45A", line: "5" } },
          { id: ADBG, busy: false, transaction: "S000", program: "RSTPDAMAIN", sessionNumber: 4, debugger: { session: 2, program: "SAPMV45A", line: "9" } },
        ],
        stopped: [{ id: USER }, { id: AGENT }],
      },
    ],
  };
  const surface = (number: number | undefined) => {
    const main = host(async (op, p) => {
      if (op === "screen") return p.session === AGENT ? fixture("va03") : titled(p.session === UDBG ? 1 : 2);
      if (op === "info") return { id: p.session, busy: false, ...(number === undefined ? {} : { sessionNumber: number }) };
      if (op === "act" && p.session === AGENT) return never();
      if (op === "sessions") return both;
      return { done: true };
    });
    return { main, s: sapguiSurface({}, { platform: "win32", transport: main.t, watchTransport: host(async () => both).t, watchMs: { first: 5, every: 5 } }) };
  };

  test("the agent's stop is the debugger that names its session, never the user's stopped one", async () => {
    const { s } = surface(2);
    const e = await (await s.open({ id: `sapgui:${AGENT}`, surface: "sapgui", where: "t" })).act({ do: "key", key: 0 }).catch((x: unknown) => x);
    expect((e as Error).message).toStartWith("The step stopped at a breakpoint");
    expect((e as Error).message).toContain(`sapgui:${ADBG}`);
    expect((e as Error).message).not.toContain(`sapgui:${UDBG}`);
    const theirs = await s.open({ id: `sapgui:${UDBG}`, surface: "sapgui", where: "t" });
    const mine = await s.open({ id: `sapgui:${ADBG}`, surface: "sapgui", where: "t" });
    for (const key of [5, 8]) {
      const a = await theirs.assess({ do: "key", key });
      expect(a.risk).toBe("commit");
      expect(decide(OFF, { do: "key", key }, a).run).toBe(false);
      expect((await mine.assess({ do: "key", key })).risk).toBe("navigate");
    }
    // The sessions list names each stopped session's own debugger.
    const list = await s.discover();
    expect(list.find((x) => x.id === `sapgui:${AGENT}`)?.title).toContain(ADBG);
  });

  test("with the session's number not known, the stop is said but no debugger becomes the agent's", async () => {
    const { s } = surface(undefined);
    const e = await (await s.open({ id: `sapgui:${AGENT}`, surface: "sapgui", where: "t" })).act({ do: "key", key: 0 }).catch((x: unknown) => x);
    expect((e as Error).message).toContain("waits in the ABAP Debugger");
    expect((e as Error).message).toContain("Tell the user");
    for (const id of [UDBG, ADBG]) expect((await (await s.open({ id: `sapgui:${id}`, surface: "sapgui", where: "t" })).assess({ do: "key", key: 8 })).risk).toBe("commit");
  });
});

describe("ABAP Debugger: the agent's stop ends when the server loses sight of it", () => {
  test("not seen for longer than OWN_MS: the user may have moved it on and stopped there again", async () => {
    const { dbg } = await stoppedByAgent(async () => ({ done: true }), () => held());
    await dbg.look({ compact: true });
    expect((await dbg.assess({ do: "key", key: 8 })).risk).toBe("navigate");
    setSystemTime(new Date(Date.now() + OWN_MS + 1000));
    try {
      const a = await dbg.assess({ do: "key", key: 8 });
      expect(a.risk).toBe("commit");
      expect(decide(OFF, { do: "key", key: 8 }, a).run).toBe(false);
    } finally {
      setSystemTime();
    }
  });

  test("seen at a place the agent did not step to: it moved without the agent", async () => {
    let line = 19;
    const { dbg } = await stoppedByAgent(async () => ({ done: true }), () => held(String(line)), () => debuggerScreen(line));
    await dbg.look({ compact: true });
    expect((await dbg.assess({ do: "key", key: 8 })).risk).toBe("navigate");
    line = 25;
    await dbg.look({ compact: true });
    expect((await dbg.assess({ do: "key", key: 8 })).risk).toBe("commit");
  });

  test("the agent's own steps keep it, wherever they go", async () => {
    let line = 19;
    const { dbg } = await stoppedByAgent(
      async () => {
        line += 1;
        return { done: true };
      },
      () => held(String(line)),
      () => debuggerScreen(line),
    );
    await dbg.look({ compact: true });
    for (let i = 0; i < 3; i++) await dbg.act({ do: "key", key: 5 });
    await dbg.look({ compact: true });
    expect((await dbg.assess({ do: "key", key: 8 })).risk).toBe("navigate");
  });

  test("a debugger that answers nothing (its program runs on) ends the stop: a later stop there is the user's", async () => {
    let running = false;
    const { dbg } = await stoppedByAgent(async () => ({ done: true }), () => held(), () => {
      if (running) throw new HostError(`STOPPED: ${DBG}|2|`);
      return debuggerScreen();
    });
    await dbg.look({ compact: true });
    running = true;
    await dbg.look({ compact: true }).catch(() => {});
    running = false;
    expect((await dbg.assess({ do: "key", key: 8 })).risk).toBe("commit");
  });
});
