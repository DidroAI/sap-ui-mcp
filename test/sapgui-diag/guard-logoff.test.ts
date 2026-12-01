/**
 * Logging off ends the user's SAP sessions: the DIAG method flags it `closes`, as the scripting surface does
 * (sapgui/assess.ts endsLogon), so the guard refuses it on its own rule (SAP_ALLOW_LOGOFF) whatever SAP_WRITE
 * says. Before, only /nex-style okcodes were flagged: a Log Off button, a key labelled "Log off" and Yes or
 * Enter on the "Log Off" popup were plain writes, and ran with SAP_WRITE=on (review of v0.6.1, S6(d)).
 */
import { describe, expect, test } from "bun:test";
import { decide, policyFromEnv } from "../../src/core/guard.js";
import type { Action } from "../../src/core/types.js";
import type { DiagElement, DiagScreen, DiagWindow } from "../../src/diag/index.js";
import { assessDiag, resolveTarget } from "../../src/sapgui-diag/index.js";

const on = policyFromEnv({ SAP_WRITE: "on" });
const off = policyFromEnv({ SAP_WRITE: "off" });
const allowed = policyFromEnv({ SAP_WRITE: "on", SAP_ALLOW_LOGOFF: "on" });

function el(e: Partial<DiagElement> & { name: string; row: number; col: number }): DiagElement {
  return { kind: "field", text: "", width: 10, input: false, hidden: false, path: [], etype: 130, ...e } as DiagElement;
}

function win(over: Partial<DiagWindow> = {}): DiagWindow {
  return {
    index: 0,
    modal: false,
    title: "SAP Easy Access",
    program: "SAPLSMTR_NAVIGATION",
    dynpro: "0100",
    guiStatus: "",
    guiStatusProgram: "",
    size: { rows: 20, cols: 156 },
    menus: [],
    toolbar: [],
    keys: [{ vkey: 3, key: "F3", text: "Back", tooltip: "", icon: "", enabled: true }],
    elements: [],
    tabstrips: [],
    tables: [],
    controls: [],
    containers: [],
    ...over,
  } as DiagWindow;
}

const LOGOFF_POPUP = win({
  index: 1,
  modal: true,
  title: "Log Off",
  program: "SAPLSPO1",
  dynpro: "0100",
  keys: [{ vkey: 12, key: "F12", text: "Cancel", tooltip: "", icon: "", enabled: true }],
  elements: [
    el({ name: "SPOP-TEXTLINE1", text: "Unsaved data will be lost.", row: 1, col: 2, width: 45 }),
    el({ name: "SPOP-TEXTLINE2", text: "Do you want to log off?", row: 2, col: 2, width: 45 }),
    el({ kind: "button", name: "SPOP-OPTION1", text: "Yes", fcode: "OPT1", input: true, row: 4, col: 2, width: 8 }),
    el({ kind: "button", name: "SPOP-OPTION2", text: "No", fcode: "OPT2", input: true, row: 4, col: 12, width: 8 }),
  ],
});

const screen = (...windows: DiagWindow[]): DiagScreen => ({ mode: 0, step: 1, session: { system: "XYZ", client: "100", user: "U", language: "E" }, windows }) as DiagScreen;
const judge = (s: DiagScreen, a: Action) => assessDiag(s, a, resolveTarget(s, a));

/** Refused with SAP_WRITE=on and off as long as logging off is not allowed; runs once it is. */
function closesLogon(s: DiagScreen, a: Action) {
  const r = judge(s, a);
  expect(r).toMatchObject({ risk: "commit", closes: true });
  for (const p of [on, off]) {
    const v = decide(p, a, r);
    expect(v.run).toBe(false);
    expect("refused" in v && v.refused).toContain("SAP_ALLOW_LOGOFF=on");
  }
  expect(decide(allowed, a, r)).toEqual({ run: true });
}

describe("logging off closes the logon (S6(d))", () => {
  test("a Log Off button, by its text or its tooltip, and in German", () => {
    closesLogon(screen(win({ elements: [el({ kind: "button", name: "BT_LOGOFF", text: "Log Off", fcode: "ZLOGOFF", input: true, row: 2, col: 2, width: 8 })] })), { do: "press", id: "{ZLOGOFF}" });
    closesLogon(screen(win({ elements: [el({ kind: "button", name: "BT_OUT", text: "", tooltip: "Log off", fcode: "ZOUT", input: true, row: 2, col: 2, width: 4 })] })), { do: "press", id: "{ZOUT}" });
    closesLogon(screen(win({ elements: [el({ kind: "button", name: "BT_ABM", text: "Abmelden", fcode: "ZABM", input: true, row: 2, col: 2, width: 8 })] })), { do: "click", id: "BT_ABM" });
  });
  test("a key labelled Log off (Shift+F3 on SAP Easy Access), by its number or by its text", () => {
    const easy = win({ keys: [{ vkey: 15, key: "Shift+F3", text: "Log off", tooltip: "", icon: "", enabled: true }] });
    closesLogon(screen(easy), { do: "key", key: 15 });
    closesLogon(screen(easy), { do: "press", id: "Log off" });
    closesLogon(screen(easy), { do: "press", id: "btn[15]" });
  });
  test("a toolbar button named Log off", () => {
    closesLogon(screen(win()), { do: "toolbar", id: "GRID", button: "Log off" });
  });
  test("Yes or Enter on the Log Off popup; No, Cancel and F12 do not", () => {
    const s = screen(win(), LOGOFF_POPUP);
    closesLogon(s, { do: "press", id: "{OPT1}" });
    closesLogon(s, { do: "key", key: 0 });
    closesLogon(s, { do: "okcode", value: "" });
    expect(judge(s, { do: "press", id: "{OPT2}" })).toMatchObject({ risk: "navigate" });
    expect(judge(s, { do: "key", key: 12 }).closes).toBeUndefined();
    expect(decide(off, { do: "key", key: 12 }, judge(s, { do: "key", key: 12 }))).toEqual({ run: true });
  });
  test("a popup that only asks to log off in its text, under another title", () => {
    const pop = { ...LOGOFF_POPUP, title: "Confirmation" } as DiagWindow;
    closesLogon(screen(win(), pop), { do: "press", id: "{OPT1}" });
    closesLogon(screen(win(), pop), { do: "key", key: 0 });
  });
  test("a save question and a plain Back stay what they were", () => {
    const save = { ...LOGOFF_POPUP, title: "Save changes", elements: [el({ name: "T1", text: "Do you want to save the changes?", row: 1, col: 2, width: 45 }), ...LOGOFF_POPUP.elements.filter((e) => e.kind === "button")] } as DiagWindow;
    const yes = judge(screen(win(), save), { do: "press", id: "{OPT1}" });
    expect(yes).toMatchObject({ risk: "commit" });
    expect(yes.closes).toBeUndefined();
    expect(judge(screen(win()), { do: "key", key: 3 })).toMatchObject({ risk: "navigate" });
    // /nex was flagged before, and still is
    expect(judge(screen(win()), { do: "okcode", value: "/nex" }).closes).toBe(true);
  });
});
