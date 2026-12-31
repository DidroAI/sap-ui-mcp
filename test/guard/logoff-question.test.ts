/**
 * A log-off question the word table (guard/words.ts LOG_OFF) does not name ("Voulez-vous vous déconnecter ?",
 * "Do you want to exit the system?") ends the logon on every surface, not only on SAP GUI: its Yes is `closes`,
 * so with SAP_WRITE=on and SAP_ALLOW_LOGOFF=off it is refused. Before, only surfaces/sapgui/assess.ts read these
 * questions; on Web GUI, Fiori, Web Dynpro and DIAG the Yes was a plain commit and ran with writes on.
 * Synthetic screens, no SAP data.
 */
import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../../src/guard/action.js";
import { decide, policyFromEnv } from "../../src/guard/guard.js";
import type { Action, Assessment } from "../../src/core/types.js";
import { asksLogoff } from "../../src/guard/words.js";
import type { DiagElement, DiagScreen, DiagWindow } from "../../src/surfaces/diag/decoder/index.js";
import { assessAction as fioriAssess } from "../../src/surfaces/fiori/risk.js";
import { assessDiag, resolveTarget } from "../../src/surfaces/diag/index.js";
import { assess as guiAssess } from "../../src/surfaces/sapgui/assess.js";
import { assessWda } from "../../src/surfaces/webdynpro/assess.js";
import type { WdaControl, WdaKind, WdaPage, WdaWindow } from "../../src/surfaces/webdynpro/page.js";
import { assessAction as webguiAssess } from "../../src/surfaces/webgui/assess.js";
import type { ControlFacts } from "../../src/surfaces/fiori/page/types.js";

const on = policyFromEnv({ SAP_WRITE: "on" });
const allowed = policyFromEnv({ SAP_WRITE: "on", SAP_ALLOW_LOGOFF: "on" });

/** [title, question, yes, no, logon language] */
const QUESTIONS: [string, string, string, string, string][] = [
  ["Confirmer", "Voulez-vous vous déconnecter ?", "Oui", "Non", "FR"],
  ["Confirm", "Do you want to exit the system?", "Yes", "No", "EN"],
  ["Bestätigen", "Wollen Sie das System verlassen?", "Ja", "Nein", "DE"],
];

/** Yes ends the logon: refused with writes on until logging off is allowed. No only declines. */
function endsTheLogon(a: Action, yes: Assessment, no: Assessment) {
  expect(yes).toMatchObject({ risk: "commit", closes: true });
  const v = decide(on, a, yes);
  expect(v.run).toBe(false);
  expect("refused" in v && v.refused).toContain("SAP_ALLOW_LOGOFF");
  expect(decide(allowed, a, yes).run).toBe(true);
  expect(no.closes).toBeUndefined();
}

test("the shared rule reads the questions the word table does not name", () => {
  for (const [, q] of QUESTIONS) expect([q, asksLogoff(q)]).toEqual([q, true]);
  expect(asksLogoff("Log Off")).toBe(true);
  for (const q of ["Do you want to save the document?", "Exit editing?", "Delete the session variant?"]) expect([q, asksLogoff(q)]).toEqual([q, false]);
});

describe("Web GUI", () => {
  const view = (title: string, q: string, yes: string, no: string) =>
    [
      "TRANSACTION ZT02  PROGRAM ZPROG  SCREEN 200  SYSTEM XYZ (100) host",
      'WINDOW wnd[0]  "Change Synthetic Order"',
      "wnd[0]/tbar[0]/okcd  command-field",
      "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
      `WINDOW wnd[1]  "${title}"`,
      `wnd[1]/usr/txtSPOP-TEXTLINE1  label  ${q}`,
      `wnd[1]/usr/btnSPOP-OPTION1  button  ${yes}`,
      `wnd[1]/usr/btnSPOP-OPTION2  button  ${no}`,
      "wnd[1]/tbar[0]/btn[12]  button  Cancel (F12)",
    ].join("\n");
  test("Yes on the question ends the logon; No and Cancel do not", () => {
    for (const [title, q, yes, no, language] of QUESTIONS) {
      const v = view(title, q, yes, no);
      const ctx = { language };
      const press = { do: "press", id: "wnd[1]/usr/btnSPOP-OPTION1" };
      endsTheLogon(press, webguiAssess(press, v, [], ctx), webguiAssess({ do: "press", id: "wnd[1]/usr/btnSPOP-OPTION2" }, v, [], ctx));
      expect(webguiAssess({ do: "key", key: 12 }, v, [], ctx).closes).toBeUndefined();
    }
  });
  test("the question inside an HTML viewer, on one line or two, reads the same", () => {
    const shown = (title: string, lines: string[], yes: string, no: string) =>
      view(title, "", yes, no).replace("wnd[1]/usr/txtSPOP-TEXTLINE1  label  ", ["wnd[1]/usr/cntlHTML_CONTROL_CON/shell  html-viewer", ...lines.map((l) => `  ${l}`)].join("\n"));
    const press = { do: "press", id: "wnd[1]/usr/btnSPOP-OPTION1" };
    const decline = { do: "press", id: "wnd[1]/usr/btnSPOP-OPTION2" };
    for (const [title, q, yes, no, language] of QUESTIONS)
      for (const lines of [[q], [q.slice(0, q.indexOf(" ", 12)), q.slice(q.indexOf(" ", 12) + 1)]]) {
        const v = shown(title, lines, yes, no);
        endsTheLogon(press, webguiAssess(press, v, [], { language }), webguiAssess(decline, v, [], { language }));
        expect(webguiAssess({ do: "key", key: 0 }, v, [], { language }).closes).toBe(true);
      }
    expect(() => webguiAssess(press, shown("Confirm", ["Save the changes before you exit the system?"], "Yes", "No"), [], { language: "EN" })).toThrow("would save and log off at once");
    // Help text in a popup that offers no answer in its body asks nothing.
    const help = ["TRANSACTION ZT02  PROGRAM ZPROG  SCREEN 200  SYSTEM XYZ (100) host", 'WINDOW wnd[0]  "Display Order"', 'WINDOW wnd[1]  "Help"', "wnd[1]/usr/cntlHTML/shell  html-viewer", "  You must log off before the change takes effect.", "wnd[1]/tbar[0]/btn[0]  button  Continue (Enter)"].join("\n");
    expect(webguiAssess({ do: "press", id: "wnd[1]/tbar[0]/btn[0]" }, help, [], { language: "EN" })).toMatchObject({ risk: "navigate" });
  });
  test("a key with no button of its own answers it too, but Cancel, Back and help do not", () => {
    const [title, q, yes, no] = QUESTIONS[1]!;
    const v = view(title, q, yes, no);
    for (const key of [0, 8, "Enter"]) expect([key, webguiAssess({ do: "key", key }, v, [], { language: "EN" }).closes]).toEqual([key, true]);
    for (const key of [12, 3, 1, 4, "Escape"]) expect([key, webguiAssess({ do: "key", key }, v, [], { language: "EN" }).closes]).toEqual([key, undefined]);
  });
  test("Yes to saving before leaving the system is refused under every policy; No logs off without saving", () => {
    const v = view("Confirm", "Save the changes before you exit the system?", "Yes", "No");
    expect(() => webguiAssess({ do: "press", id: "wnd[1]/usr/btnSPOP-OPTION1" }, v, [], { language: "EN" })).toThrow("would save and log off at once");
    expect(webguiAssess({ do: "press", id: "wnd[1]/usr/btnSPOP-OPTION2" }, v, [], { language: "EN" })).toMatchObject({ risk: "commit", closes: true });
  });
});

describe("Fiori", () => {
  const dialog = (title: string, text: string) => ({ dialog: { type: "sap.m.Dialog", title, text } });
  const button = (text: string, more: Partial<ControlFacts> = {}): ControlFacts => ({ type: "sap.m.Button", id: `__button${text.length}`, text, buttonType: "Default", ...more });
  test("Yes or OK of a dialog that asks the question ends the logon; No does not", () => {
    for (const [title, q, yes, no, language] of QUESTIONS) {
      const d = dialog(title, `${q} ${yes} ${no}`);
      const ctx = { language };
      const press = { do: "press", id: "__button3" };
      endsTheLogon(press, fioriAssess(press, button(yes, d), ctx), fioriAssess(press, button(no, d), ctx));
      expect(fioriAssess(press, button("OK", dialog(title, q)), ctx)).toMatchObject({ risk: "commit", closes: true });
    }
  });
});

describe("Web Dynpro", () => {
  let n = 0;
  const ctl = (kind: WdaKind, sid: string, label: string): WdaControl => ({ sid, dom: `WD${(++n).toString(16)}`, kind, label, states: [] });
  const page = (title: string, q: string, yes: string, no: string): WdaPage => {
    const main: WdaWindow = { name: "main", title: "Display Test Order", controls: [ctl("button", "ztest.main:v.btn_back", "Back")] };
    const popup: WdaWindow = { name: "popup1", title, controls: [ctl("text", "", q), ctl("button", "", yes), ctl("button", "", no)] };
    return { windows: [main, popup], ms: 1 };
  };
  test("Yes on the question ends the logon; No does not", () => {
    for (const [title, q, yes, no, language] of QUESTIONS) {
      const p = page(title, q, yes, no);
      const ctx = { language, app: "/ZTEST/ORDER", title: "Display Test Order" };
      const yesId = "popup1/btn[0]";
      const press = normalizeAction({ do: "press", id: yesId });
      endsTheLogon(press, assessWda(press, p, ctx), assessWda(normalizeAction({ do: "press", id: "popup1/btn[1]" }), p, ctx));
    }
    const save = page("Confirm", "Save the changes before you exit the system?", "Yes", "No");
    expect(() => assessWda(normalizeAction({ do: "press", id: "popup1/btn[0]" }), save, { language: "EN", app: "/ZTEST/ORDER", title: "Display Test Order" })).toThrow("would save and log off at once");
  });
});

describe("SAP GUI (DIAG)", () => {
  const el = (e: Partial<DiagElement> & { name: string; row: number; col: number }): DiagElement => ({ kind: "field", text: "", width: 10, input: false, hidden: false, path: [], etype: 130, ...e }) as DiagElement;
  const win = (over: Partial<DiagWindow>): DiagWindow =>
    ({ index: 0, modal: false, title: "Change Synthetic Order", program: "ZPROG", dynpro: "0200", guiStatus: "", guiStatusProgram: "", size: { rows: 20, cols: 156 }, menus: [], toolbar: [], keys: [], elements: [], tabstrips: [], tables: [], controls: [], containers: [], ...over }) as DiagWindow;
  const screen = (title: string, q: string, yes: string, no: string, language: string): DiagScreen =>
    ({
      mode: 0,
      step: 1,
      session: { system: "XYZ", client: "100", user: "U", language: language.slice(0, 1) },
      windows: [
        win({}),
        win({
          index: 1,
          modal: true,
          title,
          program: "SAPLSPO1",
          dynpro: "0100",
          keys: [{ vkey: 12, key: "F12", text: "Cancel", tooltip: "", icon: "", enabled: true }],
          elements: [
            el({ name: "SPOP-TEXTLINE1", text: q, row: 1, col: 2, width: 45 }),
            el({ kind: "button", name: "SPOP-OPTION1", text: yes, fcode: "OPT1", input: true, row: 4, col: 2, width: 8 }),
            el({ kind: "button", name: "SPOP-OPTION2", text: no, fcode: "OPT2", input: true, row: 4, col: 12, width: 8 }),
          ],
        }),
      ],
    }) as DiagScreen;
  test("Yes on the question ends the logon; No does not", () => {
    for (const [title, q, yes, no, language] of QUESTIONS) {
      const s = screen(title, q, yes, no, language);
      const judge = (a: Action) => assessDiag(s, a, resolveTarget(s, a));
      const press = { do: "press", id: "{OPT1}" };
      endsTheLogon(press, judge(press), judge({ do: "press", id: "{OPT2}" }));
    }
  });
});

describe("review: every answer and key on every surface", () => {
  const SAVE_Q = "Save the changes before you exit the system?";
  test("Web GUI: a key on a question that may also save is refused; Don't Save logs off without saving", () => {
    const v = [
      "TRANSACTION ZT02  PROGRAM ZPROG  SCREEN 200  SYSTEM XYZ (100) host",
      'WINDOW wnd[0]  "Change Synthetic Order"',
      'WINDOW wnd[1]  "Confirm"',
      `wnd[1]/usr/txtSPOP-TEXTLINE1  label  ${SAVE_Q}`,
      "wnd[1]/usr/btnSPOP-OPTION1  button  Yes",
      "wnd[1]/usr/btnSPOP-OPTION2  button  Don't Save",
      "wnd[1]/tbar[0]/btn[12]  button  Cancel (F12)",
    ].join("\n");
    for (const key of [0, 8, 2]) expect(() => webguiAssess({ do: "key", key }, v, [], { language: "EN" })).toThrow("would save and log off at once");
    expect(webguiAssess({ do: "press", id: "wnd[1]/usr/btnSPOP-OPTION2" }, v, [], { language: "EN" })).toMatchObject({ risk: "commit", closes: true });
    expect(webguiAssess({ do: "key", key: 12 }, v, [], { language: "EN" }).closes).toBeUndefined();
  });
  test("Fiori: Yes or Save to a question that also saves is refused under every policy; No and Discard log off", () => {
    const d = { dialog: { type: "sap.m.Dialog", title: "Confirm", text: `Confirm ${SAVE_Q} Yes No Discard`, buttons: ["Yes", "No", "Discard"] } };
    const b = (text: string): ControlFacts => ({ type: "sap.m.Button", id: `__b${text.length}`, text, buttonType: "Default", ...d });
    for (const yes of ["Yes", "Save", "OK"]) expect(() => fioriAssess({ do: "press", id: "x" }, b(yes), { language: "EN" })).toThrow("would save and log off at once");
    for (const no of ["No", "Discard"]) expect(fioriAssess({ do: "press", id: "x" }, b(no), { language: "EN" })).toMatchObject({ risk: "commit", closes: true });
    expect(fioriAssess({ do: "press", id: "x" }, b("Cancel"), { language: "EN" }).closes).toBeUndefined();
  });
  test("Web Dynpro: Enter or F8 with no button of their own answer the question; No to a save question logs off", () => {
    let n = 0;
    const ctl = (kind: WdaKind, label: string): WdaControl => ({ sid: "", dom: `X${++n}`, kind, label, states: [] });
    const page = (q: string): WdaPage => ({ windows: [{ name: "main", title: "Display Test Order", controls: [] }, { name: "popup1", title: "Confirm", controls: [ctl("text", q), ctl("button", "Yes"), ctl("button", "No")] }], ms: 1 });
    const ctx = { language: "EN", app: "/ZTEST/ORDER", title: "Display Test Order" };
    for (const key of ["Enter", "F8"]) {
      const a = normalizeAction({ do: "key", key });
      endsTheLogon(a, assessWda(a, page("Do you want to exit the system?"), ctx), assessWda(normalizeAction({ do: "key", key: "Escape" }), page("Do you want to exit the system?"), ctx));
      expect(() => assessWda(a, page(SAVE_Q), ctx)).toThrow("would save and log off at once");
    }
    expect(assessWda(normalizeAction({ do: "press", id: "popup1/btn[1]" }), page(SAVE_Q), ctx)).toMatchObject({ risk: "commit", closes: true });
  });
});

describe("one rule for the answers to a log-off question (guard/popup-questions.ts)", () => {
  type Answered = (q: string | string[], answer: string, language?: string) => Assessment;
  const all = (q: string | string[]) => [q].flat();
  const PLAIN = "Do you want to exit the system?";
  const SAVES = "Save the changes before you exit the system?";
  const sapgui = (q: string | string[], answer: string, language = "EN"): Assessment =>
    guiAssess(
      { transaction: "ZT02", program: "SAPLSPO1", screen: "100", language, activeWindow: "wnd[1]", windows: [{ id: "wnd[0]", title: "Change Synthetic Order", controls: [] }, { id: "wnd[1]", title: "Confirm", controls: [...all(q).map((text, i) => ({ id: `wnd[1]/usr/txtLINE${i}`, type: "GuiTextField", name: `LINE${i}`, text, tip: "" })), { id: "wnd[1]/usr/btnANSWER", type: "GuiButton", name: "ANSWER", text: answer, tip: "" }] }] },
      { do: "press", id: "wnd[1]/usr/btnANSWER" },
      { id: "wnd[1]/usr/btnANSWER", type: "GuiButton", name: "ANSWER", text: answer, tip: "" },
    );
  const webgui = (q: string | string[], answer: string, language = "EN"): Assessment =>
    webguiAssess({ do: "press", id: "wnd[1]/usr/btnANSWER" }, ["TRANSACTION ZT02  PROGRAM ZPROG  SCREEN 200  SYSTEM XYZ (100) host", 'WINDOW wnd[0]  "Change Synthetic Order"', 'WINDOW wnd[1]  "Confirm"', ...all(q).map((l, i) => `wnd[1]/usr/txtLINE${i}  label  ${l}`), `wnd[1]/usr/btnANSWER  button  ${answer}`].join("\n"), [], { language });
  const diag = (q: string | string[], answer: string, language = "EN"): Assessment => {
    const el = (e: Partial<DiagElement>) => ({ kind: "field", name: "", text: "", row: 1, col: 2, width: 40, input: false, hidden: false, path: [], etype: 130, ...e }) as DiagElement;
    const win = (over: Partial<DiagWindow>) => ({ index: 0, modal: false, title: "Change Synthetic Order", program: "ZPROG", dynpro: "0200", guiStatus: "", guiStatusProgram: "", size: { rows: 20, cols: 156 }, menus: [], toolbar: [], keys: [], elements: [], tabstrips: [], tables: [], controls: [], containers: [], ...over }) as DiagWindow;
    const s = { mode: 0, step: 1, session: { system: "XYZ", client: "100", user: "U", language }, windows: [win({}), win({ index: 1, modal: true, title: "Confirm", elements: [...all(q).map((text, i) => el({ name: `LINE${i}`, text, row: i + 1 })), el({ kind: "button", name: "ANSWER", text: answer, fcode: "OPT1", input: true, row: 4 })] })] } as DiagScreen;
    const a = { do: "press", id: "{OPT1}" };
    return assessDiag(s, a, resolveTarget(s, a));
  };
  const webdynpro = (q: string | string[], answer: string, language = "EN"): Assessment => {
    const ctl = (kind: WdaKind, dom: string, label: string): WdaControl => ({ sid: "", dom, kind, label, states: [] });
    return assessWda(normalizeAction({ do: "press", id: "popup1/btn[0]" }), { windows: [{ name: "main", title: "Display Test Order", controls: [] }, { name: "popup1", title: "Confirm", controls: [...all(q).map((l, i) => ctl("text", `A1${i}`, l)), ctl("button", "A2", answer)] }], ms: 1 }, { language, app: "/ZTEST/ORDER", title: "Display Test Order" });
  };
  const ANSWERED: [string, Answered][] = [["SAP GUI", sapgui], ["Web GUI", webgui], ["DIAG", diag], ["Web Dynpro", webdynpro]];
  test.each(ANSWERED)("%s", (_, answered) => {
    const a = { do: "press", id: "x" };
    const off = policyFromEnv({ SAP_WRITE: "off" });
    // Leaves the popup: it runs with writes off.
    for (const [q, answer] of [[PLAIN, "No"], [PLAIN, "Cancel"], [SAVES, "Cancel"]] as const) {
      const r = answered(q, answer);
      expect([q, answer, r.closes, decide(off, a, r).run]).toEqual([q, answer, undefined, true]);
    }
    // Ends the logon, and nothing else.
    for (const [q, answer] of [[PLAIN, "Yes"], [PLAIN, "Confirm"], [SAVES, "No"], [SAVES, "Don't Save"], [SAVES, "Discard"]] as const) {
      const r = answered(q, answer);
      expect([q, answer, r.risk, r.closes, decide(off, a, r).run, decide(on, a, r).run, decide(allowed, a, r).run]).toEqual([q, answer, "commit", true, false, false, true]);
    }
    // Writes too: refused under every policy.
    for (const [q, answer] of [[SAVES, "Yes"], [SAVES, "Confirm"], [PLAIN, "Discard and Post"], ["Confirm the goods receipt before you log off?", "Yes"]] as const) expect(() => answered(q, answer), `${q} ${answer}`).toThrow("and log off at once");
  });
  test.each(ANSWERED)("%s: an answer that drops the save is refused where the popup also asks another write, in any order", (_, answered) => {
    const WRITES = [
      "Save the changes and post document 4711 before you log off?",
      "Post document 4711 and save the changes before you log off?",
      ["Save the changes before you log off?", "Post document 4711?"],
      ["Post document 4711?", "Save the changes before you log off?"],
      ["Save the document before you log off?", "Cancel document 4711?"],
      ["Cancel document 4711?", "Save the document before you log off?"],
    ];
    const a = { do: "press", id: "x" };
    for (const q of WRITES) {
      for (const answer of ["Don't Save", "Discard", "Continue without saving", "Yes"]) expect(() => answered(q, answer), `${q} ${answer}`).toThrow("and log off at once");
      const no = answered(q, "No");
      expect([q, no.closes, decide(on, a, no).run, decide(allowed, a, no).run]).toEqual([q, true, false, true]);
    }
    for (const answer of ["Don't Save", "Discard", "Continue without saving"]) expect([answer, answered(["Save the changes", "before you log off?"], answer).closes]).toEqual([answer, true]);
  });
  test.each(ANSWERED)("%s: an answer that says it leaves SAP or closes its sessions logs off; Close with anything else is refused", (_, answered) => {
    const a = { do: "press", id: "x" };
    const offAllowed = policyFromEnv({ SAP_WRITE: "off", SAP_ALLOW_LOGOFF: "on" });
    const LOSS = ["Unsaved data will be lost.", "Do you want to log off?"];
    for (const [answer, language] of [["Exit SAP", "EN"], ["Exit System", "EN"], ["Exit the System", "EN"], ["Close Session", "EN"], ["Close All Sessions", "EN"], ["Exit SAP without saving", "EN"], ["Yes, exit", "EN"], ["System verlassen", "DE"], ["Alle Sitzungen schließen", "DE"], ["Quitter le système", "FR"], ["Cerrar todas las sesiones", "ES"]] as const) {
      const r = answered(LOSS, answer, language);
      expect([answer, r.risk, r.closes, decide(policyFromEnv({ SAP_WRITE: "off" }), a, r).run, decide(on, a, r).run, decide(offAllowed, a, r).run]).toEqual([answer, "commit", true, false, false, true]);
    }
    for (const answer of ["Close Period", "Close Session and Period", "Close System Order", "Exit SAP and Settle", "Close Session & Post"]) expect(() => answered(LOSS, answer), answer).toThrow("and log off at once");
    expect(() => answered("Save the changes before you log off?", "Exit SAP")).toThrow("would save and log off at once");
  });
});
