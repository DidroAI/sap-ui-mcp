/**
 * The display/change switch (bench MD-03, S/4 BP): BP opens a partner in change mode, and with writes off the guard
 * refused "Switch Between Display and Change (F6)" ("Change" beside the safe word) and every view button of the
 * change screen ("Company Code"), so the agent could not read the partner. The switch saves nothing: it follows the
 * rule of F8's "Change (F8)" (guard/safe-text.ts namesF8): to change mode SAP locks the object, Save is a step of its
 * own; to display mode SAP asks first when there is unsaved input, and that popup is judged on its own. Only a label
 * that is the switch and nothing else navigates; the view buttons still read only in display mode, and the refusal on
 * the change screen says so.
 */
import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../../src/guard/action.js";
import { decide, policyFromEnv } from "../../src/guard/guard.js";
import { switchesMode } from "../../src/guard/safe-text.js";
import type { DiagKey, DiagScreen, DiagWindow } from "../../src/surfaces/diag/decoder/index.js";
import { assess } from "../../src/surfaces/sapgui/assess.js";
import type { Control, Screen } from "../../src/surfaces/sapgui/facts.js";
import { assessDiag } from "../../src/surfaces/diag/index.js";
import { assessAction as webAssess } from "../../src/surfaces/webgui/assess.js";

const off = policyFromEnv({ SAP_WRITE: "off" });
const SWITCH = "Switch Between Display and Change   (F6)";
const btn = (id: string, text: string, tip = "", changeable = true): Control => ({ id, type: "GuiButton", name: id.slice(id.lastIndexOf("/") + 1), text, tip, changeable });

/** BP with a partner open, in change mode (Save on offer) or display mode (Save greyed), with this label on F6. */
function bp(mode: "change" | "display", f6 = SWITCH, popup?: string): Screen {
  const title = `${mode === "change" ? "Change" : "Display"} Organization: 17300031, role Supplier (Fin.Accounting)`;
  const controls: Control[] = [
    { id: "wnd[0]", type: "GuiMainWindow", name: "wnd[0]", text: title, tip: "", changeable: false },
    btn("wnd[0]/tbar[0]/btn[11]", "", "Save   (Ctrl+S)", mode === "change"),
    btn("wnd[0]/tbar[0]/btn[3]", "", "Back   (F3)"),
    btn("wnd[0]/tbar[1]/btn[6]", "", f6),
    btn("wnd[0]/tbar[1]/btn[26]", "Company Code", "Company Code   (Ctrl+F2)"),
    btn("wnd[0]/tbar[1]/btn[27]", "Release", "Release   (Ctrl+F3)"),
  ];
  const windows: Screen["windows"] = [{ id: "wnd[0]", title, controls }];
  if (popup)
    windows.push({
      id: "wnd[1]",
      title: "Save Data",
      controls: [
        { id: "wnd[1]/usr/txtMESSTXT1", type: "GuiTextField", name: "MESSTXT1", text: popup, changeable: false },
        btn("wnd[1]/usr/btnSPOP-OPTION1", "Yes"),
        btn("wnd[1]/usr/btnSPOP-OPTION2", "No"),
      ],
    });
  return { transaction: "BP", program: "SAPLBUS_LOCATOR", screen: "3000", language: "EN", activeWindow: popup ? "wnd[1]" : "wnd[0]", windows };
}

const rate = (s: Screen, a: Record<string, unknown>) => {
  const action = normalizeAction(a);
  const id = typeof a.id === "string" ? a.id : undefined;
  const target = id ? s.windows.flatMap((w) => w.controls).find((c) => c.id === id) : undefined;
  const assessment = assess(s, action, target);
  return { assessment, verdict: decide(off, action, assessment) };
};

describe("switchesMode: the switch's own name and nothing else", () => {
  test("its names in the covered languages", () => {
    for (const t of ["Switch Between Display and Change   (F6)", "Display <-> Change", "Display/Change", "Display <-> Edit", "Anzeigen <-> Ändern", "Wechseln zwischen Anzeigen und Ändern", "Afficher <-> Modifier", "Visualizar <-> Modificar"])
      expect([t, switchesMode(t)]).toEqual([t, true]);
    expect(switchesMode("", SWITCH)).toBe(true);
  });
  test("a word beside it that is not the switch's", () => {
    for (const t of ["Change", "Change (F6)", "Display", "Change Status", "Display and Change Settings", "Switch Between Display and Change and Save", "Change and Post", "Display <-> Change Release", "Display Change Documents", "Change Layout"])
      expect([t, switchesMode(t)]).toEqual([t, false]);
    expect(switchesMode(SWITCH, "Save")).toBe(false);
    expect(switchesMode("", "")).toBe(false);
  });
});

describe("SAP GUI (scripting): BP's display/change switch with writes off", () => {
  test("the switch runs from change mode, as a button and as F6", () => {
    for (const a of [{ do: "press", id: "wnd[0]/tbar[1]/btn[6]" }, { do: "key", key: "F6" }]) {
      const { assessment, verdict } = rate(bp("change"), a);
      expect(assessment.risk).toBe("navigate");
      expect(verdict.run).toBe(true);
    }
  });
  test("the switch runs from display mode too (to change mode: a lock, as Change (F8); Save is a step of its own)", () => {
    expect(rate(bp("display"), { do: "press", id: "wnd[0]/tbar[1]/btn[6]" }).verdict.run).toBe(true);
  });
  test("a view button reads in display mode", () => {
    expect(rate(bp("display"), { do: "press", id: "wnd[0]/tbar[1]/btn[26]" }).verdict.run).toBe(true);
  });
  test("in change mode a view button stays refused, and the refusal says to switch to display first", () => {
    const { assessment, verdict } = rate(bp("change"), { do: "press", id: "wnd[0]/tbar[1]/btn[26]" });
    expect(assessment.risk).toBe("commit");
    expect(verdict.run).toBe(false);
    expect((verdict as { refused?: string }).refused).toContain('switch to display mode first (button "Switch Between Display and Change (F6)", btn[6])');
    expect((verdict as { refused?: string }).refused).not.toContain("do not look for another way");
    // The second refusal in the session says it too.
    expect((decide(off, normalizeAction({ do: "press", id: "wnd[0]/tbar[1]/btn[26]" }), assessment, true) as { refused?: string }).refused).toContain("switch to display mode first");
    // In a window the user sees: still refused, the same way round said, not left for the user to save.
    for (const again of [false, true]) {
      const seen = decide(off, normalizeAction({ do: "press", id: "wnd[0]/tbar[1]/btn[26]" }), assessment, again, false, "window") as { run: boolean; refused?: string };
      expect(seen.run).toBe(false);
      expect(seen.refused).toContain("switch to display mode first");
      expect(seen.refused).not.toContain("left for the user");
      // Leaving change mode may bring SAP's save popup: its No would discard the user's own input.
      expect(seen.refused).toContain("If SAP asks whether to save, Cancel and tell the user: do not answer No");
    }
  });
  test("no switch is offered on a screen already in display mode, or one the switch would not make a display screen", () => {
    // ME22N in display mode: the title names no mode, Save is greyed. Switching would take the lock and change nothing.
    const me22n = (save: boolean): Screen => {
      const title = "Standard PO 4500000061 Created by X";
      const controls: Control[] = [
        { id: "wnd[0]", type: "GuiMainWindow", name: "wnd[0]", text: title, tip: "", changeable: false },
        btn("wnd[0]/tbar[0]/btn[11]", "", "Save   (Ctrl+S)", save),
        btn("wnd[0]/tbar[0]/btn[3]", "", "Back   (F3)"),
        btn("wnd[0]/tbar[1]/btn[6]", "", "Display <-> Change   (Ctrl+F1)"),
        btn("wnd[0]/tbar[1]/btn[9]", "Personal Setting", "Personal Setting"),
      ];
      return { transaction: "ME22N", program: "SAPLMEGUI", screen: "0014", language: "EN", activeWindow: "wnd[0]", windows: [{ id: "wnd[0]", title, controls }] };
    };
    for (const save of [false, true]) {
      const { assessment, verdict } = rate(me22n(save), { do: "press", id: "wnd[0]/tbar[1]/btn[9]" });
      expect(assessment.risk).toBe("commit");
      expect(assessment.reason).not.toContain("change mode");
      expect([save, (verdict as { refused?: string }).refused?.includes("switch to display mode")]).toEqual([save, false]);
    }
    // BP in display mode: the view button reads, and a function that is refused is not sent to the switch.
    expect(rate(bp("display"), { do: "press", id: "wnd[0]/tbar[1]/btn[26]" }).verdict.run).toBe(true);
    // A "Change" title with Save greyed (nothing to save yet): no hint either.
    const greyed = bp("change");
    greyed.windows[0]!.controls[1] = btn("wnd[0]/tbar[0]/btn[11]", "", "Save   (Ctrl+S)", false);
    expect((rate(greyed, { do: "press", id: "wnd[0]/tbar[1]/btn[26]" }).verdict as { refused?: string }).refused).not.toContain("switch to display mode");
  });
  test("a switch-named button on a popup, or the main switch while a popup is open, stays a write", () => {
    const s = bp("change");
    s.windows.push({
      id: "wnd[1]",
      title: "Information",
      controls: [
        { id: "wnd[1]/usr/txtMESSTXT1", type: "GuiTextField", name: "MESSTXT1", text: "Partner is being processed", changeable: false },
        btn("wnd[1]/usr/btnSWITCH", "", SWITCH),
      ],
    });
    s.activeWindow = "wnd[1]";
    for (const id of ["wnd[1]/usr/btnSWITCH", "wnd[0]/tbar[1]/btn[6]"]) {
      const { assessment, verdict } = rate(s, { do: "press", id });
      expect([id, assessment.risk, verdict.run]).toEqual([id, "commit", false]);
    }
  });
  test("a function that acts is refused in both modes, with no way around it offered", () => {
    for (const mode of ["change", "display"] as const) {
      const { verdict } = rate(bp(mode), { do: "press", id: "wnd[0]/tbar[1]/btn[27]" });
      expect(verdict.run).toBe(false);
      expect((verdict as { refused?: string }).refused).not.toContain("switch to display mode");
    }
    const save = rate(bp("change"), { do: "key", key: "Ctrl+S" });
    expect(save.verdict.run).toBe(false);
  });
  test("a label with more than the switch is judged by its words", () => {
    for (const label of ["Change   (F6)", "Switch Between Display and Change and Save   (F6)", "Display <-> Change Status   (F6)", "Change and Release   (F6)"]) {
      for (const a of [{ do: "press", id: "wnd[0]/tbar[1]/btn[6]" }, { do: "key", key: "F6" }]) {
        const { verdict } = rate(bp("change", label), a);
        expect([label, a.do, verdict.run]).toEqual([label, a.do, false]);
      }
    }
  });
  test("Yes on SAP's 'save?' popup after the switch is a write", () => {
    const s = bp("change", SWITCH, "Data has been changed. Do you want to save the data?");
    expect(rate(s, { do: "press", id: "wnd[1]/usr/btnSPOP-OPTION1" }).verdict.run).toBe(false);
    expect(rate(s, { do: "press", id: "wnd[1]/usr/btnSPOP-OPTION2" }).verdict.run).toBe(true);
  });
});

/** The same BP screen in Web GUI's view text. */
const WEB = (mode: "change" | "display", f6 = SWITCH) =>
  [
    "TRANSACTION BP  PROGRAM SAPLBUS_LOCATOR  SCREEN 3000  SYSTEM XYZ (100) host",
    `WINDOW wnd[0]  "${mode === "change" ? "Change" : "Display"} Organization: 17300031"`,
    "wnd[0]/tbar[0]/okcd  command-field",
    `wnd[0]/tbar[1]/btn[6]  button  ${f6}`,
  ].join("\n");

/** The same screen as DIAG reads it: F6 on the application toolbar. */
function diag(mode: "change" | "display", f6 = SWITCH): DiagScreen {
  const toolbar: DiagKey[] = [{ vkey: 6, key: "F6", text: "", tooltip: f6, icon: "", enabled: true }];
  return {
    mode: 0,
    step: 1,
    session: { language: "E", tcode: "BP" },
    windows: [
      {
        index: 0, modal: false, title: `${mode === "change" ? "Change" : "Display"} Organization: 17300031`, program: "SAPLBUS_LOCATOR", dynpro: "3000", guiStatus: "", guiStatusProgram: "", size: { rows: 17, cols: 124 }, menus: [], toolbar, keys: toolbar, tabstrips: [], tables: [], controls: [], containers: [], elements: [],
      } as unknown as DiagWindow,
    ],
  } as DiagScreen;
}

describe("Web GUI and DIAG judge the switch alike", () => {
  const F6 = normalizeAction({ do: "key", key: "F6" });
  test("the switch runs", () => {
    expect(decide(off, F6, webAssess(F6, WEB("change"), [], { language: "EN" })).run).toBe(true);
    expect(decide(off, normalizeAction({ do: "press", id: "wnd[0]/tbar[1]/btn[6]" }), webAssess(normalizeAction({ do: "press", id: "wnd[0]/tbar[1]/btn[6]" }), WEB("change"), [], { language: "EN" })).run).toBe(true);
    expect(decide(off, F6, assessDiag(diag("change"), F6)).run).toBe(true);
  });
  test("not on a popup, nor the main switch while a popup is open", () => {
    // Web GUI reads most switch names as display words (safeText, before this rule); "Visualiser <-> Modifier" only
    // this rule lets through, so it is the one that shows the gate.
    const FR = "Visualiser <-> Modifier";
    const main = normalizeAction({ do: "press", id: "wnd[0]/tbar[1]/btn[6]" });
    expect(webAssess(main, WEB("change", FR), [], { language: "FR" }).risk).toBe("navigate");
    const view = `${WEB("change", FR)}\nWINDOW wnd[1]  "Information"\nwnd[1]/usr/btnSWITCH  button  ${FR}`;
    for (const id of ["wnd[1]/usr/btnSWITCH", "wnd[0]/tbar[1]/btn[6]"]) {
      const a = normalizeAction({ do: "press", id });
      const assessment = webAssess(a, view, [], { language: "FR" });
      expect([id, assessment.risk, decide(off, a, assessment).run]).toEqual([id, "commit", false]);
    }
    const d = diag("change");
    d.windows[0]!.modal = true;
    expect(assessDiag(d, F6).risk).toBe("commit");
    expect(decide(off, F6, assessDiag(d, F6)).run).toBe(false);
  });
  test("a label with more than the switch is refused", () => {
    for (const label of ["Change   (F6)", "Switch Between Display and Change and Save   (F6)"]) {
      expect([label, decide(off, F6, webAssess(F6, WEB("change", label), [], { language: "EN" })).run]).toEqual([label, false]);
      expect([label, decide(off, F6, assessDiag(diag("change", label), F6)).run]).toEqual([label, false]);
    }
  });
});
