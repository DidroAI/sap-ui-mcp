// The agent steps through the ABAP Debugger (live, ECC, 2026-12-07): F5, F6, F7, F8, Exit with the program
// running on, tabs, scroll, a variable name to display; nothing else, whatever SAP_WRITE says.
import { describe, expect, setSystemTime, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { decide, policyFromEnv } from "../../../src/guard/guard.js";
import { type Action, ActionError } from "../../../src/core/types.js";
import { assessDebugger, debuggerPosition, sourceAround } from "../../../src/surfaces/sapgui/debugger.js";
import type { Control, Screen, SessionsFacts, Transport } from "../../../src/surfaces/sapgui/facts.js";
import { HostError, HostTimeout } from "../../../src/surfaces/sapgui/host.js";
import { OWN_MS, sapguiSurface, stoppedAt } from "../../../src/surfaces/sapgui/index.js";
import { createServer } from "../../../src/mcp/server.js";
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
/** Set by a test: reads of the debugger's session fail as the host says it once its window closed and the program still runs. */
let stoppedRead = () => false;

async function stoppedByAgent(act: (action: Record<string, unknown>) => Promise<unknown>, side: () => SessionsFacts, screenOf: () => Screen = () => debuggerScreen()) {
  let stoppedYet = false;
  const main = host(async (op, p) => {
    // Live, every read of the closed window goes through Get-Session (host-lib.ps1): "info" fails as "screen" does.
    if ((op === "screen" || op === "info") && p.session === DBG && stoppedRead()) throw new HostError("STOPPED: ||");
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
    expect(at).toEqual({ session: 1, exclusive: true, program: "SAPMV45A", include: "MV45AI0B", line: "19", event: "MODULE (PAI) BELEG_LESEN" });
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
    // A normal answer, not an error: running to the end is what F8 does.
    const m = await dbg.act({ do: "key", key: 8 });
    expect(m).toStartWith("Continue (F8): the program ran to the end of its step");
    expect(m).toContain(`"sapgui:${VA03}" answers again`);
    expect(m).toContain("idle");
    expect(m).not.toContain("Next time");
    expect(main.aborted()?.message).toContain("watched to its end");
    // The sessions list and a look at the debugger say it is idle, not that it holds a session.
    const list = await s.discover();
    expect(list.find((x) => x.id === `sapgui:${DBG}`)?.title).toContain("idle");
  });

  test("a step whose watch ran out of time on SAP GUI's scripting notice is not watched further: the step's own answer ends it", async () => {
    let quiet = false;
    let finish: (v: unknown) => void = () => {};
    const notice = new HostTimeout("SAP GUI did not answer within 20 s.", [{ title: "SAP GUI Security", text: "Allow scripting access to this connection?" }], true);
    const { dbg, main, side } = await stoppedByAgent(
      () => new Promise((r) => (finish = r)),
      () => {
        if (quiet) throw notice;
        return RUNNING;
      },
    );
    quiet = true;
    const before = side.asked.length;
    const step = dbg.act({ do: "key", key: 8 });
    for (const end = Date.now() + 2_000; side.asked.length <= before && Date.now() < end; ) await Bun.sleep(5);
    await Bun.sleep(100);
    // Asked once, then quiet: a new watch host would attach again, and SAP GUI would ask the person again.
    expect(side.asked.length).toBe(before + 1);
    finish({ done: true });
    expect(await step).toStartWith("Continue (F8): stopped at");
    expect(main.aborted()?.message).not.toContain("watched to its end");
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
    // The look after F8 answers what the window is (the server looks after every action), not an error.
    const view = await dbg.look({ compact: true });
    expect(view).toStartWith("This ABAP Debugger is idle");
    expect(view).toContain(`sapgui:${VA03}`);
    // Acting there is still refused.
    await expect(dbg.assess({ do: "key", key: 5 })).rejects.toThrow("idle");
  });

  test("Exit (Application continues running): the debugger closes, the answer points at the debugged session", async () => {
    const { dbg, main } = await stoppedByAgent(async () => ({ done: true }), () => ENDED);
    // A normal answer, not an error: Exit is how the agent is told to end.
    const said = await dbg.act({ do: "select", id: "wnd[0]/mbar/menu[0]/menu[12]" });
    expect(said).toStartWith("Exit (Application continues running): the debugger closed and the program runs on");
    expect(main.acts().at(-1)).toEqual({ do: "select", id: "wnd[0]/mbar/menu[0]/menu[12]" });
  });

  test("sap_act with Exit while the program still runs: the Exit's answer, not that the session waits in the debugger (live, ECC, 2026-12-08)", async () => {
    let exited = false;
    const { s } = await stoppedByAgent(
      async () => {
        exited = true;
        return { done: true };
      },
      // Once Exit ran, the program runs on: neither the debugged session nor the closed window answers.
      () => (exited ? RUNNING : held()),
    );
    const { server } = createServer({ policy: OFF, surfaces: [s], code: false, structured: true });
    const client = new Client({ name: "test", version: "0" }, { capabilities: {} });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    // Once Exit closed the debugger's window, a read of it fails as the host says it while the program still runs.
    stoppedRead = () => exited;
    try {
      // One action, then the same in a batch (sap_act runs them on two paths).
      const r = (await client.callTool({ name: "sap_act", arguments: { session: `sapgui:${DBG}`, action: { do: "select", id: "wnd[0]/mbar/menu[0]/menu[12]" } } })) as { isError?: boolean; content: { text?: string }[] };
      const text = r.content.map((c) => c.text ?? "").join("\n");
      expect(exited).toBe(true);
      expect(text).toStartWith("Exit (Application continues running): the debugger closed and the program runs on");
      expect(text).toContain(`sapgui:${VA03}`);
      expect(text).not.toContain("waits in the ABAP Debugger");
      expect(r.isError).not.toBe(true);
      // Structured: the Exit ran, and stopped the call there.
      expect((r as { structuredContent?: unknown }).structuredContent).toMatchObject({ ran: 1, total: 1, stopped: { why: "closed" } });
      // The closed window still does not answer (not even "info"): said so, not that it waits in the debugger.
      const look = (await client.callTool({ name: "sap_look", arguments: { session: `sapgui:${DBG}` } })) as { content: { text?: string }[] };
      const said = look.content.map((c) => c.text ?? "").join("\n");
      expect(said).toContain("This ABAP Debugger closed with Exit");
      expect(said).not.toContain("waits in the ABAP Debugger");
    } finally {
      stoppedRead = () => false;
    }
  });

  test("sap_act with Exit when the closing window still answers one read: the Exit's answer all the same (one action, a batch)", async () => {
    for (const args of [{ action: { do: "select", id: "wnd[0]/mbar/menu[0]/menu[12]" } }, { actions: [{ do: "select", id: "wnd[0]/mbar/menu[0]/menu[12]" }, { do: "key", key: "F5" }] }]) {
      let exited = false;
      let reads = 0;
      const { s } = await stoppedByAgent(
        async () => {
          exited = true;
          return { done: true };
        },
        () => held(),
      );
      const { server } = createServer({ policy: OFF, surfaces: [s], code: false });
      const client = new Client({ name: "test", version: "0" }, { capabilities: {} });
      const [a, b] = InMemoryTransport.createLinkedPair();
      await Promise.all([server.connect(a), client.connect(b)]);
      // SAP GUI closes the debugger's window a moment after Exit: the first read after it still reaches the window.
      stoppedRead = () => exited && reads++ >= 1;
      try {
        const r = (await client.callTool({ name: "sap_act", arguments: { session: `sapgui:${DBG}`, ...args } })) as { isError?: boolean; content: { text?: string }[] };
        const text = r.content.map((c) => c.text ?? "").join("\n");
        expect(text).toContain("Exit (Application continues running): the debugger closed and the program runs on");
        expect(text).not.toContain("waits in the ABAP Debugger");
        expect(r.isError).not.toBe(true);
      } finally {
        stoppedRead = () => false;
      }
    }
  });

  test("sap_act with Exit in a batch: the Exit's answer, and the actions after it do not run", async () => {
    let exited = false;
    const { s } = await stoppedByAgent(
      async () => {
        exited = true;
        return { done: true };
      },
      () => held(),
    );
    const { server } = createServer({ policy: OFF, surfaces: [s], code: false });
    const client = new Client({ name: "test", version: "0" }, { capabilities: {} });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    stoppedRead = () => exited;
    try {
      const r = (await client.callTool({ name: "sap_act", arguments: { session: `sapgui:${DBG}`, actions: [{ do: "select", id: "wnd[0]/mbar/menu[0]/menu[12]" }, { do: "key", key: "F5" }] } })) as { isError?: boolean; content: { text?: string }[] };
      const text = r.content.map((c) => c.text ?? "").join("\n");
      expect(text).toStartWith("Ran 1 of 2 actions. Stopped: after action 1, this ABAP Debugger closed with Exit.");
      expect(text).toContain("Exit (Application continues running): the debugger closed and the program runs on");
      expect(text).not.toContain("waits in the ABAP Debugger");
      expect(text).not.toContain("could not be read");
      expect(r.isError).not.toBe(true);
    } finally {
      stoppedRead = () => false;
    }
  });

  test("after Exit, a new window SAP GUI opens at the same id (the next breakpoint's debugger) is read and judged as itself", async () => {
    let exited = false;
    const { s, main } = await stoppedByAgent(
      async () => {
        exited = true;
        return { done: true };
      },
      () => held(),
    );
    const { server } = createServer({ policy: OFF, surfaces: [s], code: false });
    const client = new Client({ name: "test", version: "0" }, { capabilities: {} });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    stoppedRead = () => exited;
    try {
      const r = (await client.callTool({ name: "sap_act", arguments: { session: `sapgui:${DBG}`, action: { do: "select", id: "wnd[0]/mbar/menu[0]/menu[12]" } } })) as { content: { text?: string }[] };
      expect(r.content.map((c) => c.text ?? "").join("\n")).toStartWith("Exit (Application continues running)");
      // The program stops again: SAP GUI opens a new debugger window, at the id the closed one had.
      stoppedRead = () => false;
      const look = (await client.callTool({ name: "sap_look", arguments: { session: `sapgui:${DBG}` } })) as { isError?: boolean; content: { text?: string }[] };
      const said = look.content.map((c) => c.text ?? "").join("\n");
      expect(look.isError).not.toBe(true);
      expect(said).not.toContain("closed with Exit");
      expect(said).toContain("MV45AI0B");
      // A step there is judged on that window's own stop (one this server did not send: refused with writes off).
      const before = main.acts().length;
      const step = (await client.callTool({ name: "sap_act", arguments: { session: `sapgui:${DBG}`, action: { do: "key", key: "F8" } } })) as { content: { text?: string }[] };
      const answer = step.content.map((c) => c.text ?? "").join("\n");
      expect(answer).not.toContain("closed with Exit");
      expect(answer).toContain("this server did not send");
      expect(main.acts().length).toBe(before);
    } finally {
      stoppedRead = () => false;
    }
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
          { id: ADBG, busy: false, transaction: "S000", program: "RSTPDAMAIN", sessionNumber: 4, debugger: { session: 2, exclusive: true, program: "SAPMV45A", include: "MV45AI0B", line: "19", event: "MODULE (PAI) BELEG_LESEN" } },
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

/**
 * A surface (env `env`) whose VA03 Enter stops in the debugger: the second host answers `side()` and describes
 * the debugger's menu entries by `menus`; the debugger shows `screenOf()`, its acts answered by `act`.
 */
async function stop(o: { env?: Record<string, string>; side?: () => SessionsFacts; menus?: Record<string, string>; screenOf?: () => Screen; act?: (a: Record<string, unknown>) => Promise<unknown> } = {}) {
  const screenOf = o.screenOf ?? (() => debuggerScreen());
  const main = host(async (op, p) => {
    if (op === "screen") return p.session === VA03 ? fixture("va03") : screenOf();
    if (op === "describe") return { found: true, control: menu(String(p.control)) };
    if (op === "info") return { id: p.session, busy: false, sessionNumber: p.session === VA03 ? 1 : 2 };
    if (op === "act" && p.session === VA03) return never();
    if (op === "act") return (o.act ?? (async () => ({ done: true })))(p.action as Record<string, unknown>);
    if (op === "sessions") return (o.side ?? held)();
    return {};
  });
  const side = host(async (op, p) => {
    if (op === "describe") {
      const text = o.menus?.[String(p.control)];
      return text === undefined ? { found: false } : { found: true, control: { id: p.control, type: "GuiMenu", name: "m", text } };
    }
    return (o.side ?? held)();
  });
  const s = sapguiSurface(o.env ?? {}, { platform: "win32", transport: main.t, watchTransport: side.t, watchMs: { first: 5, every: 5 } });
  const va03 = await s.open({ id: `sapgui:${VA03}`, surface: "sapgui", where: "t" });
  const said = ((await va03.act({ do: "key", key: 0 }).catch((x: unknown) => x)) as Error).message;
  const dbg = await s.open({ id: `sapgui:${DBG}`, surface: "sapgui", where: "t" });
  return { s, main, side, dbg, said };
}
/** The debugger of `held()` as a non-exclusive one (no "(Exclusive)" in its title). */
const shared = (line = 19): Screen => {
  const sc = debuggerScreen(line);
  return { ...sc, windows: [{ ...(sc.windows[0] as Screen["windows"][number]), title: "ABAP Debugger(1)" }] };
};

describe("ABAP Debugger review (2): blockers", () => {
  test("the stop keeps the place it was found at: the user moves on and stops elsewhere before the agent's first look; F8 is the user's", async () => {
    let line = 19;
    const { dbg } = await stop({ screenOf: () => debuggerScreen(line), side: () => held("19") });
    line = 25;
    const a = await dbg.assess({ do: "key", key: 8 });
    expect(a.risk).toBe("commit");
    expect(decide(OFF, { do: "key", key: 8 }, a).run).toBe(false);
  });

  test("a stop whose place the server could not read is not the agent's", async () => {
    const noPlace = (): SessionsFacts => {
      const f = held();
      const con = f.connections[0] as SessionsFacts["connections"][number];
      return { ...f, connections: [{ ...con, sessions: con.sessions.map((x) => ({ ...x, debugger: { session: 1 } })) }] };
    };
    const { dbg, said } = await stop({ side: noPlace });
    expect(said).toContain("waits in the ABAP Debugger");
    expect(said).not.toContain("F5 step");
    expect((await dbg.assess({ do: "key", key: 8 })).risk).toBe("commit");
  });

  test("a read of the debugger whose place cannot be read ends the agent's stop", async () => {
    let blank = false;
    const { dbg } = await stop({ screenOf: () => (blank ? { ...debuggerScreen(), windows: [{ id: "wnd[0]", title: "ABAP Debugger(1)  (Exclusive)", controls: [] }] } : debuggerScreen()) });
    expect((await dbg.assess({ do: "key", key: 8 })).risk).toBe("navigate");
    blank = true;
    await dbg.look({ compact: true });
    blank = false;
    expect((await dbg.assess({ do: "key", key: 8 })).risk).toBe("commit");
  });

  test("a step that failed keeps the place it left from: a later read elsewhere is the user's", async () => {
    let line = 19;
    const { dbg } = await stop({
      screenOf: () => debuggerScreen(line),
      act: async () => {
        throw new HostError("lost");
      },
    });
    await dbg.look({ compact: true });
    await expect(dbg.act({ do: "key", key: 5 })).rejects.toThrow();
    line = 25;
    const a = await dbg.assess({ do: "key", key: 8 });
    expect(a.risk).toBe("commit");
    expect(decide(OFF, { do: "key", key: 8 }, a).run).toBe(false);
  });
});

describe("ABAP Debugger review (2): the classic stop is the agent's only right after its own act", () => {
  const classicScreen = (): Screen => ({
    transaction: "VA03",
    program: "SAPMSSY3",
    screen: "131",
    language: "EN",
    activeWindow: "wnd[0]",
    windows: [{ id: "wnd[0]", title: "Classic ABAP Debugger", controls: [{ id: "wnd[0]/usr/txtABDBG-REPID", type: "GuiTextField", name: "ABDBG-REPID", text: "SAPMV45A" }] }],
  });
  const surface = (act: () => Promise<unknown>) => {
    let shown: Screen = fixture("va03");
    const main = host(async (op) => {
      if (op === "screen") return shown;
      if (op === "act") return act();
      return {};
    });
    const s = sapguiSurface({}, { platform: "win32", transport: main.t, watchTransport: host(async () => ({})).t, watchMs: { first: 5, every: 5 } });
    return { s, show: (x: Screen) => (shown = x) };
  };

  test("an act that failed arms nothing: the user's stop found next is not said as the agent's", async () => {
    const { s, show } = surface(async () => {
      throw new HostError("lost");
    });
    const d = await s.open({ id: `sapgui:${VA03}`, surface: "sapgui", where: "t" });
    await d.look({ compact: true });
    await expect(d.act({ do: "key", key: 0 })).rejects.toThrow();
    show(classicScreen());
    expect(await d.look({ compact: true })).not.toContain("The step stopped at a breakpoint");
  });

  test("an act that returned arms only a read within a few seconds", async () => {
    const { s, show } = surface(async () => ({ done: true }));
    const d = await s.open({ id: `sapgui:${VA03}`, surface: "sapgui", where: "t" });
    await d.look({ compact: true });
    await d.act({ do: "key", key: 0 });
    setSystemTime(new Date(Date.now() + 10_000));
    try {
      show(classicScreen());
      expect(await d.look({ compact: true })).not.toContain("The step stopped at a breakpoint");
    } finally {
      setSystemTime();
    }
  });
});

describe("ABAP Debugger review (2): a non-exclusive debugger is only read with writes off", () => {
  const moves: Action[] = [{ do: "key", key: 5 }, { do: "key", key: 8 }, { do: "press", id: "wnd[0]/tbar[1]/btn[8]" }, { do: "select", id: "wnd[0]/mbar/menu[0]/menu[12]" }, { do: "key", key: 0 }];
  const judge = (sc: Screen, action: Action, own: boolean) =>
    assessDebugger(sc, action, typeof action.id === "string" ? (sc.windows[0]?.controls.find((c) => c.id === action.id) ?? menu(action.id)) : undefined, own);

  test("non-exclusive: steps, Exit and Enter refused with writes off (the agent's stop too), run with writes on", () => {
    for (const action of moves)
      for (const own of [true, false]) {
        const a = judge(shared(), action, own);
        const off = decide(OFF, action, a);
        expect(off.run).toBe(false);
        expect(off.run ? "" : off.refused).toContain("not exclusive");
        expect(off.run ? "" : off.refused).toContain("The user steps it");
        expect(decide(ON, action, a).run).toBe(true);
      }
    // A tab and scrolling are roundtrips too: refused with writes off, run with writes on.
    for (const action of [{ do: "select", id: `${TABS}/tabpMAIN_TAB_BP` }, { do: "scroll", id: EDITOR, to: "next" }] as Action[]) {
      expect(decide(OFF, action, judge(shared(), action, true)).run).toBe(false);
      expect(decide(ON, action, judge(shared(), action, true)).run).toBe(true);
    }
    // Typing a name stays in SAP GUI (Enter, which sends it, is refused above).
    const name = { do: "set", id: `${VARS}/txtDYNP_VARS-WA_QUICK_VAR_LINE_1-VARNAME[1,0]`, value: "VBAK-VBELN" } as Action;
    expect(decide(OFF, name, judge(shared(), name, true)).run).toBe(true);
  });

  test("exclusive: the agent's own steps, Exit and Enter run with writes off and on", () => {
    for (const action of moves) {
      const a = judge(debuggerScreen(), action, true);
      expect(decide(OFF, action, a).run).toBe(true);
      expect(decide(ON, action, a).run).toBe(true);
    }
  });

  test("the driver: a non-exclusive debugger's stop is said read-only with writes off, and F5 is refused there", async () => {
    const { dbg, said } = await stop({ env: { SAP_WRITE: "off" }, screenOf: () => shared() });
    expect(said).toStartWith("The step stopped at a breakpoint");
    expect(said).toContain("not exclusive");
    expect(said).not.toContain("F5 step");
    expect(decide(OFF, { do: "key", key: 5 }, await dbg.assess({ do: "key", key: 5 })).run).toBe(false);
  });
});

describe("ABAP Debugger review (2): tabs by id, texts", () => {
  test("known tab ids read; the Script tab and unknown tabs are refused, whatever their text", () => {
    const tab = (id: string, text: string): Control => ({ id: `${TABS}/${id}`, type: "GuiTab", name: id.slice(4), text });
    for (const [id, text] of [["tabpMAIN_TAB_1", "Desktop 1"], ["tabpMAIN_TAB_STRUK", "Structures"], ["tabpMAIN_TAB_DIFF", "Diff"], ["tabp_TOOL_QVS1_LOCALS", "Locals"]]) {
      const t = tab(id as string, text as string);
      expect(assessDebugger(debuggerScreen(19, [t]), { do: "select", id: t.id }, t, false).risk).toBe("read");
    }
    for (const [id, text] of [["tabpMAIN_TAB_SCRIPT", "Skript"], ["tabpMAIN_TAB_NEW", "Standard"], ["tabpZ_SCRIPTS", "Desktop 1"]]) {
      const t = tab(id as string, text as string);
      expect(() => assessDebugger(debuggerScreen(19, [t]), { do: "select", id: t.id }, t, true)).toThrow("refused in the ABAP Debugger");
    }
  });

  test("a stop no longer tracked says so: not seen for 60 s, the user continues it", async () => {
    const { dbg } = await stop();
    await dbg.look({ compact: true });
    setSystemTime(new Date(Date.now() + OWN_MS + 1000));
    try {
      const a = await dbg.assess({ do: "key", key: 8 });
      const off = decide(OFF, { do: "key", key: 8 }, a, false, false, "window");
      expect(off.run ? "" : off.refused).toContain("no longer tracked as yours (not seen for 60 s)");
      expect(off.run ? "" : off.refused).toContain("the user continues it");
    } finally {
      setSystemTime();
    }
  });

  test("the stop ends with Debugger > Exit (Application continues running) by its id when found; else F8 and the idle window", async () => {
    const found = await stop({ menus: { "wnd[0]/mbar/menu[0]/menu[12]": "Exit (Application continues running)" } });
    expect(found.said).toContain("F8 continue to the next breakpoint");
    expect(found.said).toContain('Exit (Application continues running), {"do":"select","id":"wnd[0]/mbar/menu[0]/menu[12]"}');
    expect(found.said).toEndWith("closes the debugger.");
    // Another logon language: no entry has that text.
    const german = await stop({ menus: { "wnd[0]/mbar/menu[0]/menu[0]": "Weiter", "wnd[0]/mbar/menu[0]/menu[12]": "Beenden (Anwendung läuft weiter)" } });
    expect(german.said).not.toContain("Exit (Application");
    expect(german.said).toContain("When done: F8");
    expect(german.said).toContain("(/n)");
  });
});

describe("decide: an assessment's refusal", () => {
  const a = { risk: "commit" as const, reason: "x", refusal: "Not for the agent." };
  test("never runs with writes off (and SAP_WRITE=confirm, read as off), whatever the other arguments; runs with writes on", () => {
    for (const policy of [OFF, policyFromEnv({ SAP_WRITE: "confirm" })])
      for (const risk of ["commit", "navigate", "read"] as const)
        for (const again of [false, true])
          for (const surface of [false, "fiori", "webdynpro"] as const)
            for (const visible of [undefined, "window", "tab"] as const) {
              const v = decide(policy, { do: "key", key: 8 }, { ...a, risk }, again, surface, visible);
              expect(v.run).toBe(false);
              expect(v.run ? "" : v.refused).toStartWith("Not for the agent.");
            }
    expect(decide(ON, { do: "key", key: 8 }, a).run).toBe(true);
  });
});
