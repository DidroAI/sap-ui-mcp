/**
 * SAP-163: code runners. On SE37's test screen, SE38's and SA38's start screens, SE24's Class Builder and SE80,
 * Execute runs an ABAP program, function module or method the user names: what it does is not on the screen, and it
 * may write. With writes off it is refused on every surface as a hand-over that names the control; reading the screen,
 * filling in its fields, value help and leaving still run. With writes on it runs as before. The screens are built
 * from the 2026-12-04 captures and the live check of 2026-12-16 (SE37 test screen SAPMSSY0 0120, SE38 SAPLWBABAP
 * 0100, SA38 SAPMS38M 0101, SE24 SAPLSEOD 2000, SE38's editor SAPLS38E 0500).
 */
import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../src/core/action.js";
import { decide, policyFromEnv } from "../src/core/guard.js";
import type { Action, Assessment } from "../src/core/types.js";
import type { DiagKey, DiagScreen, DiagWindow } from "../src/diag/index.js";
import { assess } from "../src/sapgui/assess.js";
import type { Control, Screen } from "../src/sapgui/facts.js";
import { assessDiag, resolveTarget } from "../src/sapgui-diag/index.js";
import { assessAction as webAssess } from "../src/webgui/assess.js";
import type { MenuEntry } from "../src/webgui/page.js";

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
const SE24: Spec = { tcode: "SE24", program: "SAPLSEOD", dynpro: "2000", title: "Class Builder: Display Class CL_ABAP_TSTMP", buttons: [[8, "In Test Environment"], [26, "Check"]], fields: [] };
const SE38_EDITOR: Spec = { tcode: "SE38", program: "SAPLS38E", dynpro: "0500", title: "ABAP Editor: Display Report RSPARAM", buttons: [[8, "Direct Processing"], [39, "Where-Used List"]], fields: [] };

const refused = (rs: [string, Action, Assessment][], why: string) => {
  for (const [surface, action, r] of rs) {
    const v = decide(off, action, r);
    expect([why, surface, r.risk, v.run]).toEqual([why, surface, "commit", false]);
    // The hand-over: the user runs it, the agent goes on; it names what runs the code.
    expect([why, surface, "refused" in v && /left to the user/.test(v.refused) && /go on with the rest of the task/.test(v.refused)]).toEqual([why, surface, true]);
    // Writes on: it runs as before.
    expect([why, surface, decide(on, action, r).run]).toEqual([why, surface, true]);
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
  test("SE24 (In Test Environment) and SE38's editor (Direct Processing) are refused; Back still runs", () => {
    refused(rated(SE24, { do: "key", key: 8 }), "SE24 F8");
    refused(rated(SE24, { do: "press", id: "wnd[0]/tbar[1]/btn[8]" }), "SE24 In Test Environment");
    refused(rated(SE38_EDITOR, { do: "key", key: 8 }), "editor F8");
    refused(rated(SE38_EDITOR, { do: "press", id: "wnd[0]/tbar[1]/btn[8]" }), "editor Direct Processing");
    runs(rated(SE38_EDITOR, { do: "key", key: 3 }), "editor Back");
    runs(rated(SE24, { do: "key", key: 3 }), "SE24 Back");
  });
  test("the refusal names the control the user presses", () => {
    const [[, a, r]] = rated(SE38, { do: "press", id: "wnd[0]/tbar[1]/btn[8]" }) as [[string, Action, Assessment]];
    const v = decide(off, a, r);
    expect("refused" in v && v.refused).toContain('press "Execute (F8)" (wnd[0]/tbar[1]/btn[8])');
    const [[, k, kr]] = rated(SE37_TEST, { do: "key", key: 8 }) as [[string, Action, Assessment]];
    const kv = decide(off, k, kr);
    expect("refused" in kv && kv.refused).toContain('press F8 ("Execute');
  });
  test("a report's own selection screen reached from SA38 is judged as any report's: Execute still runs", () => {
    const sel: Spec = { tcode: "SA38", program: "RSPARAM", dynpro: "1000", title: "Display Profile Parameters", buttons: [[8, "Execute"]], fields: [["%_P_NAME_%_APP_%-TEXT", "Name"]] };
    runs(rated(sel, { do: "key", key: 8 }), "report F8");
  });
});
