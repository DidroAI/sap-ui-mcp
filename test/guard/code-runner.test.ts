/**
 * SAP-163: code runners. On SE37's test screen, SE38's and SA38's start screens, SE24's Class Builder and SE80,
 * Execute runs an ABAP program, function module or method the user names: what it does is not on the screen, and it
 * may write. With writes off it is refused on every surface as a hand-over that names the control; reading the screen,
 * filling in its fields, value help and leaving still run. With writes on it runs as before. The screens are built
 * from the 2026-12-04 captures and the live check of 2026-12-16 (SE37 test screen SAPMSSY0 0120, SE38 SAPLWBABAP
 * 0100, SA38 SAPMS38M 0101, SE24 SAPLSEOD 2000, SE38's editor SAPLS38E 0500).
 */
import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../../src/guard/action.js";
import { codeRun } from "../../src/guard/code-runner.js";
import { decide, policyFromEnv } from "../../src/guard/guard.js";
import type { Action, Assessment } from "../../src/core/types.js";
import type { DiagKey, DiagScreen, DiagWindow } from "../../src/surfaces/diag/decoder/index.js";
import { assess } from "../../src/surfaces/sapgui/assess.js";
import type { Control, Screen } from "../../src/surfaces/sapgui/facts.js";
import { assessDiag, resolveTarget } from "../../src/surfaces/diag/index.js";
import { assessAction, assessAction as webAssess } from "../../src/surfaces/webgui/assess.js";
import { judgeMenu as webMenu, mainScreen as gui, menuAt as at, riskOf as risk, runsOff, topMenus as tops } from "../helpers/guard-screens.js";
import type { MenuEntry } from "../../src/surfaces/webgui/page/menus.js";

const off = policyFromEnv({ SAP_WRITE: "off" });
const on = policyFromEnv({ SAP_WRITE: "on" });

/** A screen as all three surfaces read it: its application toolbar (key, text), its body fields, its menu entries. */
interface Spec {
  tcode: string;
  program: string;
  dynpro: string;
  title: string;
  /** Application toolbar: btn[key] with this text ("Execute"); SAP GUI and Web GUI give the key after it. */
  buttons: [number, string][];
  /** Input fields of the body: SAP name and label. */
  fields: [string, string][];
  /** Menu entries (id under wnd[0]/mbar) and their text. */
  menus?: [string, string][];
}

const keyName = (n: number) => (n === 0 ? "Enter" : n <= 12 ? `F${n}` : n <= 24 ? `Shift+F${n - 12}` : `Ctrl+F${n - 24}`);

function com(s: Spec): Screen {
  const controls: Control[] = [
    { id: "wnd[0]", type: "GuiMainWindow", name: "wnd[0]", text: s.title, tip: "", changeable: false },
    { id: "wnd[0]/tbar[0]/btn[0]", type: "GuiButton", name: "btn[0]", text: "", tip: "Enter   (Enter)", changeable: true },
    { id: "wnd[0]/tbar[0]/btn[3]", type: "GuiButton", name: "btn[3]", text: "", tip: "Back   (F3)", changeable: true },
    ...s.buttons.map(([n, text]): Control => ({ id: `wnd[0]/tbar[1]/btn[${n}]`, type: "GuiButton", name: `btn[${n}]`, text: "", tip: `${text}   (${keyName(n)})`, changeable: true })),
    ...s.fields.map(([name, label]): Control => ({ id: `wnd[0]/usr/ctxt${name}`, type: "GuiCTextField", name, text: "", label, changeable: true })),
    ...(s.menus ?? []).map(([id, text]): Control => ({ id: `wnd[0]/mbar/${id}`, type: "GuiMenu", name: id, text, tip: "", changeable: true })),
  ];
  return { transaction: s.tcode, program: s.program, screen: s.dynpro, language: "EN", activeWindow: "wnd[0]", windows: [{ id: "wnd[0]", title: s.title, controls }] };
}

function web(s: Spec): [string, MenuEntry[]] {
  const view = [
    `TRANSACTION ${s.tcode}  PROGRAM ${s.program}  SCREEN ${s.dynpro}  SYSTEM XYZ (100) host`,
    `WINDOW wnd[0]  "${s.title}"`,
    "wnd[0]/tbar[0]/okcd  command-field",
    "wnd[0]/tbar[0]/btn[0]  button  Enter (Enter)",
    "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
    ...s.buttons.map(([n, text]) => `wnd[0]/tbar[1]/btn[${n}]  button  ${text} (${keyName(n)})`),
    ...s.fields.map(([name, label]) => `wnd[0]/usr/ctxt${name}  field  ${label} = ""  (edit)`),
  ].join("\n");
  const menus = (s.menus ?? []).map(([id, text]): MenuEntry => ({ sid: `wnd[0]/mbar/${id}`, text, key: "" }));
  return [view, menus];
}

function diag(s: Spec): DiagScreen {
  const keys: DiagKey[] = [
    { vkey: 0, key: "Enter", text: "Enter", tooltip: "Enter", icon: "", enabled: true },
    { vkey: 3, key: "F3", text: "Back", tooltip: "Back (F3)", icon: "", enabled: true },
    ...s.buttons.map(([n, text]): DiagKey => ({ vkey: n, key: keyName(n), text: "", tooltip: text, icon: "", enabled: true })),
  ];
  return {
    mode: 0,
    step: 1,
    session: { language: "E", tcode: s.tcode },
    windows: [
      {
        index: 0, modal: false, title: s.title, program: s.program, dynpro: s.dynpro, guiStatus: "", guiStatusProgram: "", size: { rows: 20, cols: 120 }, menus: [], toolbar: keys, keys: [], keysRead: true, tabstrips: [], tables: [], controls: [], containers: [], elements: [],
      } as unknown as DiagWindow,
    ],
  } as DiagScreen;
}

/** An action as each surface rates it; DIAG presses a toolbar key by btn[N], and runs a menu entry with its key. */
function rated(s: Spec, a: Record<string, unknown>): [string, Action, Assessment][] {
  const action = normalizeAction(a);
  const out: [string, Action, Assessment][] = [];
  const c = com(s);
  const target = typeof action.id === "string" ? c.windows[0]?.controls.find((x) => x.id === action.id) : undefined;
  out.push(["com", action, assess(c, action, target)]);
  const [view, menus] = web(s);
  out.push(["web", action, webAssess(action, view, menus, { language: "EN" })]);
  if (typeof action.id !== "string" || !action.id.includes("/mbar/")) {
    const d = diag(s);
    const da = typeof action.id === "string" && /tbar\[1\]\/btn\[\d+\]$/.test(action.id) ? normalizeAction({ ...a, id: action.id.replace(/^.*\//, "") }) : action;
    out.push(["diag", da, assessDiag(d, da, resolveTarget(d, da))]);
  }
  return out;
}

const SE37_TEST: Spec = { tcode: "SE37", program: "SAPMSSY0", dynpro: "0120", title: "Test Function Module: Initial Screen", buttons: [[8, "Execute"], [31, "Debugging"]], fields: [["RFC_READ_TABLE-QUERY_TABLE", "QUERY_TABLE"]] };
const SE38: Spec = {
  tcode: "SE38",
  program: "SAPLWBABAP",
  dynpro: "0100",
  title: "ABAP Editor: Initial Screen",
  buttons: [[8, "Execute"], [17, "Debugging"], [18, "With Variant"], [25, "Variants"], [39, "Where-Used List"]],
  fields: [["RS38M-PROGRAMM", "Program"]],
  menus: [["menu[0]/menu[7]/menu[1]", "Direct Processing"], ["menu[0]/menu[7]/menu[4]", "Background"], ["menu[0]/menu[7]/menu[6]", "With Variant"], ["menu[2]/menu[0]", "Variants"]],
};
const SA38: Spec = { tcode: "SA38", program: "SAPMS38M", dynpro: "0101", title: "ABAP: Program Execution", buttons: [[8, "Execute"], [9, "Background"]], fields: [["RS38M-PROGRAMM", "Program"]] };
const SE24: Spec = { tcode: "SE24", program: "SAPLSEOD", dynpro: "2000", title: "Class Builder: Display Class CL_ABAP_TSTMP", buttons: [[8, "In Test Environment"], [26, "Check"]], fields: [], menus: [["menu[0]/menu[9]", "Unit Tests"]] };
const SE38_EDITOR: Spec = { tcode: "SE38", program: "SAPLS38E", dynpro: "0500", title: "ABAP Editor: Display Report RSPARAM", buttons: [[8, "Direct Processing"], [39, "Where-Used List"]], fields: [] };

const refused = (rs: [string, Action, Assessment][], why: string) => {
  for (const [surface, action, r] of rs) {
    const v = decide(off, action, r);
    expect([why, surface, r.risk, v.run]).toEqual([why, surface, "commit", false]);
    // decide's hand-over: the user runs it; nothing is open for change here, so no lock and no leaving.
    expect([why, surface, "refused" in v && /runs ABAP code/.test(v.refused) && /left to the user/.test(v.refused) && /nothing is locked/.test(v.refused)]).toEqual([why, surface, true]);
    // Writes on: it runs as before.
    expect([why, surface, decide(on, action, r).run]).toEqual([why, surface, true]);
  }
};
/** Refused with writes off, but not as a code run: judged as on main (a popup's key, the debugger, a cursor move). */
const refusedNotAsRun = (rs: [string, Action, Assessment][], why: string) => {
  for (const [surface, action, r] of rs) {
    const v = decide(off, action, r);
    expect([why, surface, v.run, /runs ABAP code/.test(r.reason)]).toEqual([why, surface, false, false]);
  }
};
const runs = (rs: [string, Action, Assessment][], why: string) => {
  for (const [surface, action, r] of rs) expect([why, surface, decide(off, action, r).run]).toEqual([why, surface, true]);
};

describe("code runners: Execute is the user's step with writes off", () => {
  test("SE37's test screen: Execute (F8, its button, /8) and Debugging are refused", () => {
    for (const s of [SE37_TEST, { ...SE37_TEST, tcode: "SE80" }]) {
      refused(rated(s, { do: "key", key: 8 }), `${s.tcode} F8`);
      refused(rated(s, { do: "press", id: "wnd[0]/tbar[1]/btn[8]" }), `${s.tcode} Execute button`);
      refused(rated(s, { do: "okcode", value: "/8" }), `${s.tcode} /8`);
      refused(rated(s, { do: "press", id: "wnd[0]/tbar[1]/btn[31]" }), `${s.tcode} Debugging`);
    }
  });
  test("SE37's test screen: entering parameters, value help and Back still run", () => {
    runs(rated(SE37_TEST, { do: "set", id: "wnd[0]/usr/ctxtRFC_READ_TABLE-QUERY_TABLE", value: "T000" }), "set a parameter");
    runs(rated(SE37_TEST, { do: "f4", id: "wnd[0]/usr/ctxtRFC_READ_TABLE-QUERY_TABLE" }), "value help");
    runs(rated(SE37_TEST, { do: "key", key: 3 }), "Back");
    runs(rated(SE37_TEST, { do: "press", id: "wnd[0]/tbar[0]/btn[3]" }), "Back button");
  });
  test("SE37's Function Builder: Test/Execute (F8) only opens the test screen and still runs", () => {
    const fb: Spec = { tcode: "SE37", program: "SAPLSFUNCTION_BUILDER", dynpro: "3000", title: "Function Builder: Display RFC_READ_TABLE", buttons: [[8, "Test/Execute"]], fields: [] };
    runs(rated(fb, { do: "key", key: 8 }), "SE37 Test/Execute");
    runs(rated(fb, { do: "press", id: "wnd[0]/tbar[1]/btn[8]" }), "SE37 Test/Execute button");
  });
  test("SE38's start screen: Execute, Debugging, With Variant and the Execute menu's entries are refused", () => {
    refused(rated(SE38, { do: "key", key: 8 }), "F8");
    refused(rated(SE38, { do: "press", id: "wnd[0]/tbar[1]/btn[8]" }), "Execute");
    refused(rated(SE38, { do: "press", id: "wnd[0]/tbar[1]/btn[17]" }), "Debugging");
    refused(rated(SE38, { do: "press", id: "wnd[0]/tbar[1]/btn[18]" }), "With Variant");
    refused(rated(SE38, { do: "select", id: "wnd[0]/mbar/menu[0]/menu[7]/menu[1]" }), "Direct Processing");
    refused(rated(SE38, { do: "select", id: "wnd[0]/mbar/menu[0]/menu[7]/menu[4]" }), "Background");
    refused(rated(SE38, { do: "select", id: "wnd[0]/mbar/menu[0]/menu[7]/menu[6]" }), "With Variant entry");
  });
  test("SE38's start screen: naming the program, Variants and Where-Used still run", () => {
    runs(rated(SE38, { do: "set", id: "wnd[0]/usr/ctxtRS38M-PROGRAMM", value: "RSPARAM" }), "set the program");
    runs(rated(SE38, { do: "press", id: "wnd[0]/tbar[1]/btn[25]" }), "Variants");
    runs(rated(SE38, { do: "select", id: "wnd[0]/mbar/menu[2]/menu[0]" }), "Variants entry");
    runs(rated(SE38, { do: "key", key: 3 }), "Back");
  });
  test("SA38: Execute, Background and Enter (which may start the program) are refused; naming it still runs", () => {
    refused(rated(SA38, { do: "key", key: 8 }), "F8");
    refused(rated(SA38, { do: "press", id: "wnd[0]/tbar[1]/btn[8]" }), "Execute");
    refused(rated(SA38, { do: "press", id: "wnd[0]/tbar[1]/btn[9]" }), "Background");
    refused(rated(SA38, { do: "key", key: 0 }), "Enter");
    refused(rated(SA38, { do: "okcode", value: "/0" }), "/0 (Enter)");
    runs(rated(SA38, { do: "set", id: "wnd[0]/usr/ctxtRS38M-PROGRAMM", value: "RSPARAM" }), "set the program");
    runs(rated(SA38, { do: "key", key: 3 }), "Back");
  });
  test("SE24's In Test Environment only opens the test environment and still runs; Unit Tests and SE38's editor's Direct Processing are refused", () => {
    runs(rated(SE24, { do: "key", key: 8 }), "SE24 F8");
    runs(rated(SE24, { do: "press", id: "wnd[0]/tbar[1]/btn[8]" }), "SE24 In Test Environment");
    refused(rated(SE24, { do: "select", id: "wnd[0]/mbar/menu[0]/menu[9]" }), "SE24 Unit Tests");
    // The test environment is a test frame (SAPMSSY0 under SE24): Execute there is refused.
    refused(rated({ ...SE37_TEST, tcode: "SE24", title: "Test Class CL_ABAP_TSTMP" }, { do: "key", key: 8 }), "SE24 test environment F8");
    refused(rated(SE38_EDITOR, { do: "key", key: 8 }), "editor F8");
    refused(rated(SE38_EDITOR, { do: "press", id: "wnd[0]/tbar[1]/btn[8]" }), "editor Direct Processing");
    runs(rated(SE38_EDITOR, { do: "key", key: 3 }), "editor Back");
    runs(rated(SE24, { do: "key", key: 3 }), "SE24 Back");
  });
  test("SE80: F8 is the open object's; Test/Execute and In Test Environment run, Direct Processing is refused, F8 with no words is not run", () => {
    const se80 = (b: string): Spec => ({ tcode: "SE80", program: "SAPLWB_INITIAL_TOOL", dynpro: "0100", title: "Object Navigator", buttons: [[8, b]], fields: [] });
    runs(rated(se80("Test/Execute"), { do: "key", key: 8 }), "SE80 FM Test/Execute");
    // A class's "In Test Environment": no code run; judged as before (not known to be safe on SAP GUI off a display screen).
    for (const [surface, , r] of rated(se80("In Test Environment"), { do: "press", id: "wnd[0]/tbar[1]/btn[8]" })) expect([surface, /runs ABAP code/.test(r.reason)]).toEqual([surface, false]);
    refused(rated(se80("Direct Processing"), { do: "key", key: 8 }), "SE80 program Direct Processing");
    // No words: judged as any key with no button (not known), never run; on DIAG, which reads the active keys, F8 not active does nothing.
    const bare: Spec = { tcode: "SE80", program: "SAPLWB_INITIAL_TOOL", dynpro: "0100", title: "Object Navigator", buttons: [], fields: [] };
    for (const [surface, action, r] of rated(bare, { do: "key", key: 8 })) expect([surface, decide(off, action, r).run && !/F8 is not active/.test(r.reason), /runs ABAP code/.test(r.reason)]).toEqual([surface, false, false]);
  });
  test("the test screen reached by forward navigation from another workbench transaction (sy-tcode SE38, SE84, SE11) is a code runner", () => {
    for (const tcode of ["SE38", "SE84", "SE11", "SE15", "SE18"]) {
      const s = { ...SE37_TEST, tcode };
      refused(rated(s, { do: "key", key: 8 }), `${tcode} F8`);
      refused(rated(s, { do: "press", id: "wnd[0]/tbar[1]/btn[8]" }), `${tcode} Execute`);
      runs(rated(s, { do: "set", id: "wnd[0]/usr/ctxtRFC_READ_TABLE-QUERY_TABLE", value: "T000" }), `${tcode} set a parameter`);
      runs(rated(s, { do: "key", key: 3 }), `${tcode} Back`);
    }
    // SAPMSSY0 elsewhere (a report's list under VA05) is no code runner.
    const list = { ...SE37_TEST, tcode: "VA05", buttons: [[8, "Execute"]] as [number, string][] };
    for (const [, , r] of rated(list, { do: "key", key: 8 })) expect(/runs ABAP code/.test(r.reason)).toBe(false);
  });
  test('"/*" before SA38, START_REPORT, SAT or SE30 skips the first screen with Enter: refused; "/n" before them still runs', () => {
    const menu: Spec = { tcode: "SESSION_MANAGER", program: "SAPLSMTR_NAVIGATION", dynpro: "0100", title: "SAP Easy Access", buttons: [], fields: [] };
    for (const t of ["SA38", "START_REPORT", "SAT", "SE30", "sa38"]) {
      refused(rated(menu, { do: "okcode", value: `/*${t}` }), `/*${t}`);
      refused(rated(menu, { do: "okcode", value: `/* ${t}` }), `/* ${t}`);
      refused(rated(menu, { do: "okcode", value: `/n/*${t}` }), `/n/*${t}`);
      refused(rated(menu, { do: "okcode", value: `/o /* ${t}` }), `/o /* ${t}`);
      runs(rated(menu, { do: "okcode", value: `/n${t}` }), `/n${t}`);
    }
    const [[, a, r]] = rated(menu, { do: "okcode", value: "/*SA38" }) as [[string, Action, Assessment]];
    expect("refused" in decide(off, a, r, false, false, "window") && (decide(off, a, r, false, false, "window") as { refused: string }).refused).toContain('enter "/*SA38" in the command field');
    // Other transactions: "/*" judged as before.
    for (const [surface, , x] of rated(menu, { do: "okcode", value: "/*VA03" })) expect([surface, /runs ABAP code/.test(x.reason)]).toEqual([surface, false]);
  });
  test("SA38: the function codes SAP takes as Enter (ENTR, ENTE, ENTER, E) and PICK are refused as Enter is; BACK still runs", () => {
    for (const code of ["ENTR", "ENTE", "ENTER", "E", "PICK", "=ENTR"]) refused(rated(SA38, { do: "okcode", value: code }), code);
    runs(rated(SA38, { do: "okcode", value: "BACK" }), "BACK");
    // Elsewhere ENTR is Enter, as before.
    runs(rated(SE38, { do: "okcode", value: "ENTR" }), "SE38 ENTR");
  });
  test("editor cursor moves and the System menu's debugger entries are not code runs (judged as before)", () => {
    const editor: Spec = { ...SE38_EDITOR, menus: [["menu[5]/menu[11]/menu[0]", "Debug ABAP"], ["menu[5]/menu[11]/menu[1]", "Debug System"]] };
    expect(codeRun({ tcode: "SE38", program: "SAPLS38E" }, normalizeAction({ do: "key", key: "Shift+F11" }), { vkey: 23, texts: ["Go to Start of Unit"], main: true })).toBeUndefined();
    refusedNotAsRun(rated(editor, { do: "select", id: "wnd[0]/mbar/menu[5]/menu[11]/menu[0]" }), "Debug ABAP");
    refusedNotAsRun(rated(editor, { do: "select", id: "wnd[0]/mbar/menu[5]/menu[11]/menu[1]" }), "Debug System");
  });
  test("a popup over a code runner is judged as any popup: F8 there is no code run, and still not run", () => {
    expect(codeRun({ tcode: "SE38", program: "SAPLWBABAP" }, normalizeAction({ do: "key", key: "F8" }), { vkey: 8, texts: [undefined], main: false })).toBeUndefined();
    const c = com(SE38);
    c.windows.push({ id: "wnd[1]", title: "Program Attributes", controls: [{ id: "wnd[1]", type: "GuiModalWindow", name: "wnd[1]", text: "Program Attributes", tip: "", changeable: false }] });
    c.activeWindow = "wnd[1]";
    const a = normalizeAction({ do: "key", key: 8 });
    const r = assess(c, a);
    expect([decide(off, a, r).run, /runs ABAP code/.test(r.reason)]).toEqual([false, false]);
  });
  test("the refusal is decide's hand-over: names the control, says where the user sees it, and is short when repeated", () => {
    const [[, a, r]] = rated(SE38, { do: "press", id: "wnd[0]/tbar[1]/btn[8]" }) as [[string, Action, Assessment]];
    const text = (again: boolean, seen?: "window") => {
      const v = decide(off, a, r, again, false, seen);
      return "refused" in v ? v.refused : "";
    };
    expect(text(false, "window")).toContain('ask the user to press "Execute (F8)" (wnd[0]/tbar[1]/btn[8]) in their SAP window');
    expect(text(false)).toContain("in their own SAP");
    expect(text(false)).not.toContain("go on with the rest");
    expect(text(true, "window")).toContain("Do not retry it");
    expect(text(true, "window").length).toBeLessThan(text(false, "window").length);
    const [[, k, kr]] = rated(SE37_TEST, { do: "key", key: 8 }) as [[string, Action, Assessment]];
    const kv = decide(off, k, kr, false, false, "window");
    expect("refused" in kv && kv.refused).toContain('press "Execute (F8)" in their SAP window');
  });
  test("a report's own selection screen reached from SA38 is judged as any report's: Execute still runs", () => {
    const sel: Spec = { tcode: "SA38", program: "RSPARAM", dynpro: "1000", title: "Display Profile Parameters", buttons: [[8, "Execute"]], fields: [["%_P_NAME_%_APP_%-TEXT", "Name"]] };
    runs(rated(sel, { do: "key", key: 8 }), "report F8");
  });
});

// ---- With Variant chosen under a popup (SAP-163, guard inventory of 2026-12-16) --------------------------------------

// SAP-9 guard inventory of 2026-12-16, SAP-163: SE38's Program > Execute > With Variant on SAP GUI, chosen in the main
// window while SE38's popup is open (SAP GUI then names the popup's program, SAPLSKEY, not SE38's).

describe("SAP-163: With Variant chosen in SE38's main window while its popup is open (SAP GUI names the popup's program)", () => {
  const popupOver = (tcode: string): Screen => {
    const controls: Control[] = [
      { id: "wnd[0]", type: "GuiMainWindow", name: "wnd[0]", text: "ABAP Editor: Initial Screen", tip: "", changeable: false },
      { id: "wnd[0]/mbar/menu[0]/menu[7]/menu[6]", type: "GuiMenu", name: "With Variant", text: "With Variant", tip: "", changeable: true },
      { id: "wnd[0]/mbar/menu[2]/menu[0]", type: "GuiMenu", name: "Variants", text: "Variants", tip: "", changeable: true },
    ];
    const popup: Control[] = [
      { id: "wnd[1]", type: "GuiModalWindow", name: "wnd[1]", text: "Program Attributes", tip: "", changeable: false },
      { id: "wnd[1]/tbar[0]/btn[12]", type: "GuiButton", name: "btn[12]", text: "", tip: "Cancel   (F12)", changeable: true },
    ];
    return {
      transaction: tcode,
      program: "SAPLSKEY",
      screen: "1000",
      language: "EN",
      activeWindow: "wnd[1]",
      windows: [
        { id: "wnd[0]", title: "ABAP Editor: Initial Screen", controls },
        { id: "wnd[1]", title: "Program Attributes", controls: popup },
      ],
    };
  };
  const rate = (s: Screen, raw: Record<string, unknown>) => {
    const action = normalizeAction(raw);
    const target = s.windows.flatMap((w) => w.controls).find((c) => c.id === action.id);
    const a = assess(s, action, target);
    return { a, off: runsOff(action, a), on: decide(on, action, a).run };
  };
  test("SE38, SA38, SE80 (its editor has the same menu): refused as a code run; the popup's Cancel still runs", () => {
    for (const tcode of ["SE38", "SA38", "SE80"]) {
      const r = rate(popupOver(tcode), { do: "select", id: "wnd[0]/mbar/menu[0]/menu[7]/menu[6]" });
      expect([tcode, r.a.risk, r.off, r.on, /runs ABAP code/.test(r.a.reason)]).toEqual([tcode, "commit", false, true, true]);
      expect([tcode, rate(popupOver(tcode), { do: "press", id: "wnd[1]/tbar[0]/btn[12]" }).off]).toEqual([tcode, true]);
    }
  });
  test("a transaction that runs no code, under a popup, is no code runner", () => {
    const r = rate(popupOver("VA03"), { do: "select", id: "wnd[0]/mbar/menu[0]/menu[7]/menu[6]" });
    expect(/runs ABAP code/.test(r.a.reason)).toBe(false);
  });
  test("Web GUI: the same, by the popup in the view", () => {
    const view = [
      "TRANSACTION SE38  PROGRAM SAPLSKEY  SCREEN 1000  SYSTEM XYZ (100) host",
      'WINDOW wnd[0]  "ABAP Editor: Initial Screen"',
      "wnd[0]/tbar[0]/okcd  command-field",
      'WINDOW wnd[1]  "Program Attributes"',
      "wnd[1]/tbar[0]/btn[12]  button  Cancel (F12)",
    ].join("\n");
    const menus = [...tops(["Program", "Edit", "Goto", "Utilities", "Environment"]), at("menu[0]/menu[7]", "Execute"), at("menu[0]/menu[7]/menu[6]", "With Variant")];
    const w = webMenu(view, menus, "menu[0]/menu[7]/menu[6]");
    expect([w.a.risk, w.off, /runs ABAP code/.test(w.a.reason)]).toEqual(["commit", false, true]);
    const cancel = normalizeAction({ do: "press", id: "wnd[1]/tbar[0]/btn[12]" });
    expect(runsOff(cancel, assessAction(cancel, view, menus, { language: "EN" }))).toBe(true);
  });
});

// ---- an ABAP editor line (Haiku pilot) -------------------------------------------------------------------------------

// The Haiku pilot of 2026-11-23: typing one line of SE38's editor changes input and saves nothing.

describe("SAP GUI: an ABAP editor line", () => {
  const ED = "wnd[0]/usr/cntlEDITOR/shellcont/shell";
  const editor = gui("SE38", "ABAP Editor", [
    {
      id: ED,
      type: "GuiShell",
      name: "shell",
      sub: "AbapEditor",
      editor: { lineCount: 3, first: 1, last: 3, cursorLine: 1, cursorCol: 1, lines: ["REPORT z.", "", "WRITE 'hi'."] },
    },
  ]);
  test("set of one line changes input and is not a save", () => {
    expect(risk(editor, { do: "set", id: ED, row: 2, value: "WRITE 'there'." })).toBe("navigate");
  });
});
