/**
 * F8 and F2, the program's own keys, with writes off; Execute on a selection screen; a line of a classic list.
 *
 * SAP-10: F8 decided for a button whose words are unknown. F8 is counted safe because on a selection screen
 * it is Execute and a report reads; but F8 is the program's own key, and a program may bind any function to
 * it. The rule, on every surface (guard/safe-text.ts ownKeyDecides): F8 decides only where the words say no more
 * than its own name ("Execute", "Execute Report", "Programm ausführen"); any other words decide by themselves,
 * and words that are not known to be safe are a write. SM35's "Process (F8)" ran under SAP_WRITE=off on DIAG
 * (SAP-9 guard inventory). With no words (no button, an icon alone) F8 is trusted only on a selection screen:
 * DIAG reads a function on F8 where SAP GUI scripting and Web GUI show no button (VA03, SE14, SM59).
 */
import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../../src/guard/action.js";
import { decide, policyFromEnv } from "../../src/guard/guard.js";
import type { Action, Assessment } from "../../src/core/types.js";
import type { DiagKey, DiagScreen, DiagWindow } from "../../src/surfaces/diag/decoder/index.js";
import { assess } from "../../src/surfaces/sapgui/assess.js";
import type { Control, Screen } from "../../src/surfaces/sapgui/facts.js";
import { assessDiag, resolveTarget } from "../../src/surfaces/diag/index.js";
import { assessAction as webAssess } from "../../src/surfaces/webgui/assess.js";
import { mergeLabels } from "../../src/surfaces/webgui/field-labels.js";
import * as guardScreens from "../helpers/guard-screens.js";
import { field, name, REFUSED, RUNS, screen, web, webScreen, win } from "../helpers/guard-screens.js";

const off = policyFromEnv({ SAP_WRITE: "off" });
const F8 = normalizeAction({ do: "key", key: 8 });
const btn = (id: string, text: string, tip = ""): Control => ({ id, type: "GuiButton", name: id.slice(id.lastIndexOf("/") + 1), text, tip, changeable: true });

/** The label of a select-option: the mark of a generated selection screen ("%_S_KUNNR_%_APP_%-TEXT"). */
const SELECT_OPTION = "%_S_KUNNR_%_APP_%-TEXT";

/**
 * A report's screen in SAP GUI (scripting), with this button on F8 (or `n`) of the application toolbar (or none);
 * a selection screen (a select-option's label on it) when `selection`.
 */
function com(f8?: { text: string; tip: string }, selection = false, n = 8): Screen {
  const controls: Control[] = [{ id: "wnd[0]", type: "GuiMainWindow", name: "wnd[0]", text: "Customer Line Items", tip: "", changeable: false }, btn("wnd[0]/tbar[0]/btn[3]", "", "Back   (F3)")];
  if (f8) controls.push(btn(`wnd[0]/tbar[1]/btn[${n}]`, f8.text, f8.tip));
  if (selection) controls.push({ id: `wnd[0]/usr/txt${SELECT_OPTION}`, type: "GuiTextField", name: SELECT_OPTION, text: "Customer", changeable: false });
  return { transaction: "ZPAY", program: "ZPAYRUN", screen: "1000", language: "EN", activeWindow: "wnd[0]", windows: [{ id: "wnd[0]", title: "Customer Line Items", controls }] };
}

/** The same screen as DIAG reads it: F8 (or `n`) among its keys (or not), with the standard selection screen's status when `selection`. */
function diag(f8?: { text: string; tip: string }, selection = false, n = 8): DiagScreen {
  const keys: DiagKey[] = [{ vkey: 3, key: "F3", text: "Back", tooltip: "Back (F3)", icon: "", enabled: true }];
  if (f8) keys.push({ vkey: n, key: `F${n}`, text: f8.text, tooltip: f8.tip, icon: "", enabled: true });
  return {
    mode: 0,
    step: 1,
    session: { language: "E", tcode: "ZPAY" },
    windows: [
      {
        index: 0, modal: false, title: "Customer Line Items", program: "ZPAYRUN", dynpro: "1000", guiStatus: selection ? "%_00" : "", guiStatusProgram: selection ? "RSSYSTDB" : "", size: { rows: 17, cols: 124 }, menus: [], toolbar: keys, keys: [], keysRead: true, tabstrips: [], tables: [], controls: [], containers: [], elements: [],
      } as unknown as DiagWindow,
    ],
  } as DiagScreen;
}

/**
 * The same screen as Web GUI's view shows it: built as the reader builds it, the select-option's label merged into
 * its field's line by mergeLabels (src/surfaces/webgui/screen.ts), so its "%_APP_%" id is gone from the view. A selection
 * screen is screen 1000; another screen of the report is 0100.
 */
const WEB = (text: string | undefined, selection = false, n = 8) =>
  [
    `TRANSACTION ZPAY  PROGRAM ZPAYRUN  SCREEN ${selection ? "1000" : "0100"}  SYSTEM XYZ (100) host`,
    'WINDOW wnd[0]  "Customer Line Items"',
    ...mergeLabels([
      "wnd[0]/tbar[0]/okcd  command-field",
      ...(text !== undefined ? [`wnd[0]/tbar[1]/btn[${n}]  button  ${text}`] : []),
      ...(selection ? [`wnd[0]/usr/txt${SELECT_OPTION}  label  Customer`, 'wnd[0]/usr/ctxtS_KUNNR-LOW  field  = ""  (edit)', 'wnd[0]/usr/ctxtS_KUNNR-HIGH  field  = ""  (edit)', "wnd[0]/usr/btn%_S_KUNNR_%_APP_%-VALU_PUSH  button  Multiple selection"] : []),
    ]),
  ].join("\n");

/** The key (F8, or `n`) pressed, and its button pressed, as SAP GUI (scripting), DIAG and Web GUI rate them. */
function ratings(text: string, tip: string, selection = false, n = 8): [string, Action, Assessment][] {
  const s = com({ text, tip }, selection, n);
  const d = diag({ text, tip }, selection, n);
  const key = normalizeAction({ do: "key", key: n });
  const press = normalizeAction({ do: "press", id: `wnd[0]/tbar[1]/btn[${n}]` });
  const dpress = normalizeAction({ do: "press", id: `btn[${n}]` });
  return [
    ["com key", key, assess(s, key)],
    ["com press", press, assess(s, press, s.windows[0]?.controls.find((c) => c.id === `wnd[0]/tbar[1]/btn[${n}]`))],
    ["diag key", key, assessDiag(d, key)],
    ["diag press", dpress, assessDiag(d, dpress, resolveTarget(d, dpress))],
    ["web key", key, webAssess(key, WEB(tip || `${text}   (F${n})`, selection, n), [], { language: "EN" })],
    ["web press", press, webAssess(press, WEB(tip || `${text}   (F${n})`, selection, n), [], { language: "EN" })],
  ];
}

describe("F8 decides only where the words say no more than Execute", () => {
  test("a button on F8 whose words are unknown is a write: refused under SAP_WRITE=off on every surface", () => {
    for (const [text, tip] of [
      ["Settle", "Settle   (F8)"],
      ["Run Payment", "Run Payment   (F8)"],
      ["Execute Payment Run", "Execute Payment Run   (F8)"],
      ["Konto ausgleichen", "Konto ausgleichen   (F8)"],
      ["", "Settle   (F8)"],
      ["Print", "Print   (F8)"],
      ["Process", "Process session"],
      ["Mass Processing", "Mass Processing   (F8)"],
    ] as [string, string][])
      for (const [surface, action, r] of ratings(text, tip)) {
        expect([text, surface, r.risk]).toEqual([text, surface, "commit"]);
        expect([text, surface, decide(off, action, r).run]).toEqual([text, surface, false]);
      }
  });
  test("Execute on a selection screen still runs with writes off (a report reads)", () => {
    for (const [text, tip] of [
      ["", "Execute   (F8)"],
      ["Execute", "Execute   (F8)"],
      ["Execute Report", "Execute Report   (F8)"],
      ["Programm ausführen", "Programm ausführen   (F8)"],
      ["", ""],
      // F8's other names in SAP's tools (SAP-9 inventory, labelled read or navigate): SE16N, SM12, SE37, SE51,
      // and a switch to change mode (MD04, FS00). SE37's "Test/Execute" only opens the test screen; Execute on that
      // test screen, and on SE38's, SA38's and the SE24 and SE80 test screens, runs code and is refused (SAP-163,
      // test/guard/code-runner.test.ts): these screens are a report's (ZPAYRUN), not a code runner's.
      ["", "Online   (F8)"],
      ["List", "List"],
      ["", "Test/Execute   (F8)"],
      ["", "Test   (F8)"],
      ["Change Element", "Change Element"],
      ["Edit cost element", "Edit cost element"],
    ] as [string, string][])
      for (const selection of [false, true]) {
        if (!selection && !text && !tip) continue;
        for (const [surface, action, r] of ratings(text, tip, selection)) expect([text, selection, surface, r.risk, decide(off, action, r).run]).toEqual([text, selection, surface, "navigate", true]);
      }
  });
  test("F8 with no words, or with no button, is trusted only on a selection screen", () => {
    // DIAG reads "Execute Search" on F8 of VA03's initial screen, "Mass Processing" in SE14, "Create" in SM59, where
    // SAP GUI scripting and Web GUI show no button: an F8 they cannot read may be any function.
    for (const [surface, action, r] of ratings("", "")) expect([surface, r.risk, decide(off, action, r).run]).toEqual([surface, "commit", false]);
    const none: [string, Assessment][] = [
      ["com", assess(com(), F8)],
      ["web", webAssess(F8, WEB(undefined), [], { language: "EN" })],
      // DIAG with no key read at all: a missing F8 proves nothing.
      ["diag", assessDiag({ ...diag(), windows: [{ ...diag().windows[0], toolbar: [], keys: [], keysRead: false } as DiagWindow] }, F8)],
    ];
    for (const [surface, r] of none) expect([surface, r.risk, decide(off, F8, r).run]).toEqual([surface, "commit", false]);
    // On a selection screen F8 with no button is still Execute.
    for (const [surface, r] of [
      ["com", assess(com(undefined, true), F8)],
      ["web", webAssess(F8, WEB(undefined, true), [], { language: "EN" })],
      ["diag", assessDiag(diag(undefined, true), F8)],
    ] as [string, Assessment][])
      expect([surface, r.risk]).toEqual([surface, "navigate"]);
  });
  test("Web GUI: a selection screen of parameters only, its labels merged into their fields, still trusts F8 with no words", () => {
    const view = [
      "TRANSACTION ZPAY  PROGRAM ZPAYRUN  SCREEN 1000  SYSTEM XYZ (100) host",
      'WINDOW wnd[0]  "Customer Line Items"',
      ...mergeLabels(["wnd[0]/tbar[0]/okcd  command-field", "wnd[0]/tbar[1]/btn[8]  button  ", "wnd[0]/usr/txt%_P_BUKRS_%_APP_%-TEXT  label  Company Code", 'wnd[0]/usr/ctxtP_BUKRS  field  = ""  (edit)']),
    ].join("\n");
    // The label's id is gone from the view: only the screen (1000, with Execute's btn[8]) says it is a selection screen.
    expect(view).not.toContain("%_APP_%");
    for (const action of [F8, normalizeAction({ do: "press", id: "wnd[0]/tbar[1]/btn[8]" })]) expect([action.do, webAssess(action, view, [], { language: "EN" }).risk]).toEqual([action.do, "navigate"]);
    // The same on another screen of the report: unknown, a write.
    expect(webAssess(F8, view.replace("SCREEN 1000", "SCREEN 0100"), [], { language: "EN" }).risk).toBe("commit");
  });
  test("DIAG: an F8 the screen's active keys do not list runs nothing", () => {
    const r = assessDiag(diag(), F8);
    expect([r.risk, r.reason]).toEqual(["navigate", "key 8: F8 is not active on this screen"]);
  });
  test("DIAG: a missing F8 proves nothing unless the function keys were read whole and nothing was lost since", () => {
    const w = diag().windows[0] as DiagWindow;
    for (const [why, screen] of [
      // Only the toolbar read, or the key list cut short by the budget or a damaged entry (classic.ts menu()).
      ["keys not read whole", { ...diag(), windows: [{ ...w, keysRead: false }] }],
      ["a message lost", { ...diag(), damaged: true }],
      ["menu entries over the budget", { ...diag(), unread: ["menu entries (2 times)"] }],
    ] as [string, DiagScreen][]) {
      const r = assessDiag(screen, F8);
      expect([why, r.risk, decide(off, F8, r).run]).toEqual([why, "commit", false]);
    }
  });
  test("a safe word on F8 still decides by itself", () => {
    for (const [surface, action, r] of ratings("Display Material", "Display Material   (F8)")) expect([surface, decide(off, action, r).run]).toEqual([surface, true]);
  });
  test("Change or Edit with a word that acts, or a commit word, is not F8's name", () => {
    for (const [text, tip] of [
      ["Change and Print", "Change and Print   (F8)"],
      ["Change Status", "Change Status   (F8)"],
      // A verb on no list beside Change or Edit: every word must be F8's name or what it names.
      ["Edit and Settle", "Edit and Settle   (F8)"],
      ["Change and Pay", "Change and Pay   (F8)"],
    ] as [string, string][])
      for (const [surface, action, r] of ratings(text, tip)) expect([text, surface, decide(off, action, r).run]).toEqual([text, surface, false]);
  });
  test("Change or Edit with any other object is not F8's name: a write, refused under off (Web GUI too)", () => {
    for (const text of ["Change Prices", "Change Price", "Change Password", "Change Approver", "Price Change", "Edit Conditions", "Change User", "Edit Approval"])
      for (const [surface, action, r] of ratings(text, `${text}   (F8)`)) {
        expect([text, surface, r.risk]).toEqual([text, surface, "commit"]);
        expect([text, surface, decide(off, action, r).run]).toEqual([text, surface, false]);
      }
  });
  test("Execute in other logon languages SAP ships still runs; F8 words in none of the tables are a write", () => {
    for (const tip of ["Esegui   (F8)", "Uitvoeren   (F8)", "実行   (F8)"])
      for (const [surface, action, r] of ratings("", tip)) if (!surface.startsWith("web")) expect([tip, surface, decide(off, action, r).run]).toEqual([tip, surface, true]);
    for (const [surface, action, r] of ratings("", "Izvrši   (F8)")) if (!surface.startsWith("web")) expect([surface, decide(off, action, r).run]).toEqual([surface, false]);
    // Web GUI judges a language it does not cover by Back, Exit and Cancel only, as on main: "実行" stays a write there.
    expect(webAssess(F8, WEB("実行   (F8)"), [], { language: "JA" }).risk).toBe("commit");
  });
  test("the system toolbar's keys still decide by the key (Back with no words)", () => {
    const s = com();
    expect(decide(off, normalizeAction({ do: "key", key: 3 }), assess(s, normalizeAction({ do: "key", key: 3 }))).run).toBe(true);
  });
});

/**
 * F2 is Choose: it opens what the cursor is on (a list's line, a table's row), and a double-click reaches SAP as
 * F2. It is the program's own key as F8 is: it decides only for its own names (guard/safe-text.ts namesF2), and a
 * function bound to it under other words ("Process (F2)") is judged by them, for the key, its button and a
 * double-click alike. With no words it stays Choose: a plain list's line opens.
 */
describe("F2 decides only where the words say no more than Choose", () => {
  test("a function on F2 whose words are unknown is a write: refused under SAP_WRITE=off on every surface", () => {
    // "Item" is one of F2's names, but a verb beside it that is on no list is still a write ("Settle Item").
    for (const text of ["Process", "Process session", "Settle", "Run Payment", "Konto ausgleichen", "Settle Item", "Clear Item", "Pay Item", "Item Billing", "Dispatch Item", "Edit and Settle"])
      for (const [surface, action, r] of ratings(text, `${text}   (F2)`, false, 2)) {
        expect([text, surface, r.risk]).toEqual([text, surface, "commit"]);
        expect([text, surface, decide(off, action, r).run]).toEqual([text, surface, false]);
      }
  });
  test("F2's own names, and none, still run with writes off", () => {
    for (const [text, tip] of [
      ["Choose", "Choose   (F2)"],
      ["", "Selection Options   (F2)"],
      ["Item Detail", "Item Detail"],
      ["", "Select Individual Object"],
      ["Analysis", "Analyze session"],
      ["Details", "Details   (F2)"],
      ["Change", "Change   (F2)"],
      ["Item", "Item   (F2)"],
      ["", "Details of element   (F2)"],
      ["", "Condition detail   (F2)"],
      ["Navigate", "Navigate   (F2)"],
      ["", "Selection List   (F2)"],
      ["", ""],
    ] as [string, string][])
      for (const [surface, action, r] of ratings(text, tip, false, 2)) expect([text, surface, r.risk, decide(off, action, r).run]).toEqual([text, surface, "navigate", true]);
  });
  test("a double-click on a list's line is judged by what F2 opens there", () => {
    const line = (f2?: string) => {
      const s = com(f2 === undefined ? undefined : { text: f2, tip: `${f2}   (F2)` }, false, 2);
      const lbl: Control = { id: "wnd[0]/usr/lbl[1,3]", type: "GuiLabel", name: "lbl[1,3]", text: "0000012345", changeable: false };
      s.windows[0]?.controls.push(lbl);
      const dbl = normalizeAction({ do: "dblclick", id: lbl.id });
      const view = `${WEB(f2 === undefined ? undefined : `${f2}   (F2)`, false, 2)}\nwnd[0]/usr/lbl[1,3]  label  0000012345`;
      return [assess(s, dbl, lbl), webAssess(dbl, view, [], { language: "EN" })].map((r) => [r.risk, decide(off, dbl, r).run]);
    };
    expect(line("Process")).toEqual([["commit", false], ["commit", false]]);
    expect(line("Settle")).toEqual([["commit", false], ["commit", false]]);
    expect(line("Choose")).toEqual([["navigate", true], ["navigate", true]]);
    expect(line(undefined)).toEqual([["navigate", true], ["navigate", true]]);
  });
});

// ---- Execute on a selection screen that says the report updates (field test of 2026-12-14) ---------------------------

// Field test of 2026-12-14 (SAP-107): Execute (F8, or Enter on a popup's selection screen) where the screen's switches
// ("Test Run" not ticked, "Update Run" chosen) or its title say the report updates (core updateRunReason) is refused,
// now on SAP GUI too (it ran there). The guard inventory of 2026-12-04: a report's selection screen that only reads.

describe("Execute on a selection screen whose switches or title say the report updates (field test of 2026-12-14)", () => {
  const { com } = guardScreens;
  const box = (id: string, text: string, selected: boolean, type = "GuiCheckBox"): Control => ({ id, type, name: name(id).replace(/^(chk|rad)/, ""), text, tip: "", changeable: true, selected });
  const selLabel = (w: string, p: string, text: string): Control => ({ id: `${w}/usr/txt%_${p}_%_APP_%-TEXT`, type: "GuiTextField", name: `%_${p}_%_APP_%-TEXT`, text, tip: "", changeable: false });

  function reportCom(opts: { title?: string; program?: string; switches?: Control[]; popup?: boolean; list?: boolean } = {}): Screen {
    const w = opts.popup ? "wnd[1]" : "wnd[0]";
    const body = [selLabel(w, "S_JOB", "Job Name"), field(`${w}/usr/ctxtS_JOB-LOW`, "Z*"), ...(opts.list ? [field(`${w}/usr/ctxtP_VARI`, "")] : []), ...(opts.switches ?? [])];
    const execute = opts.popup ? btn("wnd[1]/tbar[0]/btn[0]", "", "Execute   (Enter)") : btn("wnd[0]/tbar[1]/btn[8]", "", "Execute   (F8)");
    const title = opts.title ?? (opts.popup ? "Settlement Run Parameters" : "Deletion of Jobs");
    return {
      transaction: opts.popup ? "KO88" : "SM36",
      program: opts.program ?? (opts.popup ? "SAPLKO71" : "RSBTCDEL2"),
      screen: "1000",
      language: "EN",
      activeWindow: w,
      windows: opts.popup
        ? [win("wnd[0]", "Actual Settlement: Order", [btn("wnd[0]/tbar[0]/btn[3]", "", "Back   (F3)")]), win("wnd[1]", title, [...body, execute])]
        : [win("wnd[0]", title, [btn("wnd[0]/tbar[0]/btn[3]", "", "Back   (F3)"), execute, ...body])],
    };
  }

  describe("SAP GUI: Execute on a selection screen whose switches or title say the report updates", () => {
    const f8 = { do: "press", id: "wnd[0]/tbar[1]/btn[8]" } as const;
    const enter = { do: "press", id: "wnd[1]/tbar[0]/btn[0]" } as const;
    const test0 = (on: boolean, w = "wnd[0]") => box(`${w}/usr/chkP_TEST`, "Test Run", on);
    test("refused: Test Run not ticked, Update Run chosen, a title that acts; F8 and Enter, by button and by key", () => {
      expect(com(reportCom({ title: "Job Overview", switches: [test0(false)] }), f8)).toEqual(REFUSED);
      expect(com(reportCom({ title: "Job Overview", switches: [test0(false)] }), { do: "key", key: 8 })).toEqual(REFUSED);
      expect(com(reportCom({ title: "Job Overview", switches: [box("wnd[0]/usr/radP_UPD", "Update Run", true, "GuiRadioButton"), box("wnd[0]/usr/radP_SIM", "Simulation", false, "GuiRadioButton")] }), f8)).toEqual(REFUSED);
      expect(com(reportCom(), f8)).toEqual(REFUSED);
      expect(com(reportCom({ popup: true, switches: [test0(false, "wnd[1]")] }), enter)).toEqual(REFUSED);
      expect(com(reportCom({ popup: true, switches: [test0(false, "wnd[1]")] }), { do: "key", key: 0 })).toEqual(REFUSED);
      // A screen without Execute's button: F8 is judged as the key of the selection screen.
      const bare = reportCom({ title: "Job Overview", switches: [test0(false)] });
      bare.windows[0]!.controls = bare.windows[0]!.controls.filter((c) => c.id !== "wnd[0]/tbar[1]/btn[8]");
      expect(com(bare, { do: "key", key: 8 })).toEqual(REFUSED);
    });
    test("runs: Test Run ticked, a list's title, a report that asks for its list's layout, a dialog program's screen", () => {
      expect(com(reportCom({ switches: [test0(true)] }), f8)).toEqual(RUNS);
      expect(com(reportCom({ title: "Job Overview" }), f8)).toEqual(RUNS);
      expect(com(reportCom({ list: true }), f8)).toEqual(RUNS);
      expect(com(reportCom({ program: "SAPMSSY0" }), f8)).toEqual(RUNS);
      expect(com(reportCom({ popup: true, switches: [test0(true, "wnd[1]")] }), enter)).toEqual(RUNS);
    });
  });

  describe("Execute on a report's selection screen that only reads, on both GUIs (inventory of 2026-12-04)", () => {
    test("COOIS: a switch whose name holds PROD as part of a word (SELECT_PRODORDS) is no update run", () => {
      const s = reportCom({ title: "Production Order Information System", program: "PPIO_ENTRY", switches: [box("wnd[0]/usr/chkPPIO_ENTRY_SC1100-SELECT_PRODORDS", "", true)] });
      expect(com(s, { do: "press", id: "wnd[0]/tbar[1]/btn[8]" })).toEqual(RUNS);
      // P_PROD is still the update run's switch.
      const prod = reportCom({ title: "Production Order Information System", program: "PPIO_ENTRY", switches: [box("wnd[0]/usr/chkP_PROD", "", true)] });
      expect(com(prod, { do: "press", id: "wnd[0]/tbar[1]/btn[8]" })).toEqual(REFUSED);
    });
    test("SP01: 'Output controller' is the monitor's name, not output to issue; a title that deletes is still refused", () => {
      expect(com(reportCom({ title: "Output controller: Spool request selection screen", program: "RSPOSP01NR" }), { do: "press", id: "wnd[0]/tbar[1]/btn[8]" })).toEqual(RUNS);
      expect(com(reportCom({ title: "Output controller: Delete Spool Requests", program: "RSPOSP01NR" }), { do: "press", id: "wnd[0]/tbar[1]/btn[8]" })).toEqual(REFUSED);
      const view = (title: string) => [
        "TRANSACTION SP01  PROGRAM RSPOSP01NR  SCREEN 2000  SYSTEM ABA (800) host",
        `WINDOW wnd[0]  "${title}"`,
        "wnd[0]/tbar[1]/btn[8]  button  Execute (F8)",
        "wnd[0]/usr/txt%_S_RQIDEN_%_APP_%-TEXT  label  Spool request number",
        'wnd[0]/usr/txtS_RQIDEN-LOW  field  Spool request number = ""  (edit)',
      ];
      expect(web(view("Output controller: Spool request selection screen"), { do: "press", id: "wnd[0]/tbar[1]/btn[8]" })).toEqual(RUNS);
      expect(web(view("Output controller: Delete Spool Requests"), { do: "press", id: "wnd[0]/tbar[1]/btn[8]" })).toEqual(REFUSED);
    });
  });
});

// ---- F8 with no button, or with a popup open: what the answer says (field test of 2026-12-16) ------------------------

// Field test of 2026-12-16 (SAP-154), texts: F8 with no button says it executes only on a selection screen, and that
// Enter goes on from an initial screen; with a popup open it names the popup (review of #222).

describe("F8 with no button (ME13, VF05): nothing was sent, and the answer says what goes on instead", () => {
  test("SAP GUI and Web GUI", () => {
    const me13 = screen({ transaction: "ME13", program: "SAPMM06I", windows: [win("wnd[0]", "Display Info Record: Initial Screen", [btn("wnd[0]/tbar[0]/btn[3]", "", "Back   (F3)"), field("wnd[0]/usr/ctxtEINA-INFNR", "5300000558")])] });
    const k = normalizeAction({ do: "key", key: "F8" });
    const a: Assessment = assess(me13, k, undefined);
    expect(a.reason).toContain("Enter goes on");
    const v = decide(off, k, a);
    expect(v.run).toBe(false);
    if (!v.run) expect(v.refused).toStartWith("nothing was sent:");
    const vf05 = webScreen("VF05", "SAPMV65A", "List of Billing Documents", ['wnd[0]/usr/ctxtFACOM-KUNDE  field  Payer = "484"  (edit)  (f4)']);
    const w = webAssess(k, vf05.join("\n"), [], { language: "EN" });
    expect(w.risk).toBe("commit");
    expect(w.reason).toContain('sap_look {"id":"mbar"}');
    expect(decide(off, k, w).run).toBe(false);
  });
});

describe("review: F8 with a popup open names the popup", () => {
  test("SAP GUI and Web GUI: the answer says to answer or close the popup first", () => {
    const s = screen({
      transaction: "MMBE",
      program: "RMMMBESTN",
      screen: "1000",
      windows: [
        win("wnd[0]", "Stock Overview: Company Code/Plant/Storage Location/Batch", [btn("wnd[0]/tbar[1]/btn[8]", "", "Execute   (F8)")]),
        win("wnd[1]", "Storage Location 500 Entries", [btn("wnd[1]/tbar[0]/btn[12]", "", "Cancel   (F12)")]),
      ],
    });
    const k = normalizeAction({ do: "key", key: "F8" });
    const a = assess(s, k, undefined);
    expect(a.risk).toBe("commit");
    expect(a.reason).toContain('open popup "Storage Location 500 Entries"');
    expect(a.reason).not.toContain("initial screen");
    const v = [
      "TRANSACTION MMBE  PROGRAM RMMMBESTN  SCREEN 1000  SYSTEM S4H (300)  USER U",
      'WINDOW wnd[0]  "Stock Overview"',
      "wnd[0]/tbar[1]/btn[8]  button  Execute (F8)",
      'WINDOW wnd[1]  "Storage Location 500 Entries"',
      "wnd[1]/tbar[0]/btn[12]  button  Cancel (F12)",
    ];
    const w = webAssess(k, v.join("\n"), [], { language: "EN" });
    expect(w.risk).toBe("commit");
    expect(w.reason).toContain('open popup "Storage Location 500 Entries"');
    expect(w.reason).not.toContain("initial screen");
  });
});

// ---- a line of a classic list, judged as F2 (field test of 2026-12-16) -----------------------------------------------

// Field test of 2026-12-16 (SAP-154): SM37 (Web GUI), a click or press on a line of a classic list is judged as F2
// there; the review of #222 gives select, click and press one answer.

describe("SM37: click or press on a line of a classic list (Web GUI)", () => {
  const list = (f2 = "Job Details (F2)") =>
    webScreen("SM37", "SAPLBTCH", "Job Overview", [
      `wnd[0]/tbar[1]/btn[2]  button  ${f2}`,
      "wnd[0]/tbar[1]/btn[14]  button  Delete (Shift+F2)",
      "wnd[0]/usr  list  7 rows (visible 6, below 13 title rows; scroll for the others)",
      "  row 0: Job Name {1} | Spool {2}",
      "  row 1: SAP_REORG_JOBS {1} | {2}",
    ]);
  test("it runs, judged as F2 on that line", () => {
    expect(web(list(), { do: "click", id: "usr", row: 1, col: "1" })).toEqual(RUNS);
    expect(web(list(), { do: "press", id: "usr", row: 1 })).toEqual(RUNS);
  });
  test("still refused: F2 that writes there, and a click on the list with no line", () => {
    expect(web(list("Release (F2)"), { do: "click", id: "usr", row: 1, col: "1" })).toEqual(REFUSED);
    expect(web(list(), { do: "click", id: "usr" })).toEqual(REFUSED);
  });
});

describe("review: select, click and press on a line of a classic list get one answer (SM37)", () => {
  const list = (f2: string) =>
    webScreen("SM37", "SAPLBTCH", "Job Overview", [`wnd[0]/tbar[1]/btn[2]  button  ${f2}`, "wnd[0]/usr  list  2 rows", "  row 0: Job Name {1}", "  row 1: SAP_REORG_JOBS {1}"]);
  test("each is judged as F2", () => {
    for (const d of ["select", "click", "press"] as const) {
      expect([d, ...web(list("Choose (F2)"), { do: d, id: "usr", row: 1, col: "1" })]).toEqual([d, ...RUNS]);
      expect([d, ...web(list("Release (F2)"), { do: d, id: "usr", row: 1, col: "1" })]).toEqual([d, ...REFUSED]);
      expect([d, ...web(list("Spool (F2)"), { do: d, id: "usr", row: 1, col: "1" })]).toEqual([d, ...REFUSED]);
    }
  });
});
