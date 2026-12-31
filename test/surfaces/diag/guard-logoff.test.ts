/**
 * Logging off ends the user's SAP sessions: the DIAG method flags it `closes`, as the scripting surface does
 * (surfaces/sapgui/assess.ts endsLogon), so the guard refuses it on its own rule (SAP_ALLOW_LOGOFF) whatever SAP_WRITE
 * says. Before, only /nex-style okcodes were flagged: a Log Off button, a key labelled "Log off" and Yes or
 * Enter on the "Log Off" popup were plain writes, and ran with SAP_WRITE=on (review of v0.6.1, S6(d)).
 * A log-off question is read in the popup's whole text, whatever its title; an action that would also save is
 * refused under every policy, as the guard judges writing and logging off by separate rules.
 */
import { describe, expect, test } from "bun:test";
import { decide, policyFromEnv } from "../../../src/guard/guard.js";
import type { Action } from "../../../src/core/types.js";
import type { DiagElement, DiagScreen, DiagWindow } from "../../../src/surfaces/diag/decoder/index.js";
import { assessDiag, DiagDriver, resolveTarget } from "../../../src/surfaces/diag/index.js";
import { Traffic } from "../../../src/surfaces/diag/traffic.js";

const on = policyFromEnv({ SAP_WRITE: "on" });
const off = policyFromEnv({ SAP_WRITE: "off" });
const allowed = policyFromEnv({ SAP_WRITE: "on", SAP_ALLOW_LOGOFF: "on" });
const logoffOnly = policyFromEnv({ SAP_WRITE: "off", SAP_ALLOW_LOGOFF: "on" });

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
const japanese = (...windows: DiagWindow[]): DiagScreen => ({ ...screen(...windows), session: { system: "XYZ", client: "100", user: "U", language: "J" } }) as DiagScreen;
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
    // over a transaction: over SAP Easy Access a question is taken as SAP's Log Off popup (see below)
    const yes = judge(screen(win({ title: "Change Sales Order", program: "SAPMV45A" }), save), { do: "press", id: "{OPT1}" });
    expect(yes).toMatchObject({ risk: "commit" });
    expect(yes.closes).toBeUndefined();
    expect(judge(screen(win()), { do: "key", key: 3 })).toMatchObject({ risk: "navigate" });
    // /nex was flagged before, and still is
    expect(judge(screen(win()), { do: "okcode", value: "/nex" }).closes).toBe(true);
  });
});

/** Refused whatever the policy: it would save and end the logon at once, and nothing is judged to run. */
function savesAndLogsOff(s: DiagScreen, a: Action) {
  expect(() => judge(s, a)).toThrow(/would (save|post|write).* and log off at once.*Save on its own first/);
}

describe("a log-off question in the popup's text, under any title (review of the S6(d) fix)", () => {
  const titled = (title: string) => ({ ...LOGOFF_POPUP, title }) as DiagWindow;
  test("titled Confirm or Bestätigen (a commit word): Yes, Enter and an empty okcode still log off", () => {
    for (const title of ["Confirm", "Bestätigen"]) {
      const s = screen(win(), titled(title));
      closesLogon(s, { do: "press", id: "{OPT1}" });
      closesLogon(s, { do: "key", key: 0 });
      closesLogon(s, { do: "okcode", value: "" });
      expect(judge(s, { do: "press", id: "{OPT2}" }).risk).toBe("navigate");
      expect(judge(s, { do: "key", key: 12 }).closes).toBeUndefined();
    }
  });
  test("titled Save or Post: Yes could do both, so it is refused under every policy", () => {
    for (const title of ["Save", "Post"]) {
      const s = screen(win(), titled(title));
      savesAndLogsOff(s, { do: "press", id: "{OPT1}" });
      savesAndLogsOff(s, { do: "key", key: 0 });
    }
  });
  test("answered by the popup's keys only (Yes is Enter, No is F12): Enter logs off, F12 does not", () => {
    const keysOnly = win({
      index: 1,
      modal: true,
      title: "Confirmation",
      program: "ZPOP",
      keys: [
        { vkey: 0, key: "Enter", text: "Yes", tooltip: "", icon: "", enabled: true },
        { vkey: 12, key: "F12", text: "No", tooltip: "", icon: "", enabled: true },
      ],
      elements: [el({ name: "TXT", text: "Do you want to log off?", row: 1, col: 2, width: 40 })],
    });
    const s = screen(win(), keysOnly);
    closesLogon(s, { do: "key", key: 0 });
    closesLogon(s, { do: "press", id: "Yes" });
    // a key the popup does not show is never rated safer
    closesLogon(s, { do: "key", key: 5 });
    const no = judge(s, { do: "key", key: 12 });
    expect(no.risk).toBe("navigate");
    expect(decide(off, { do: "key", key: 12 }, no)).toEqual({ run: true });
  });
});

describe("saving and logging off at once is refused whatever the policy (review of the S6(d) fix)", () => {
  test("a button or a key that says both, Ctrl+S labelled Save and Log Off too", () => {
    savesAndLogsOff(screen(win({ elements: [el({ kind: "button", name: "BT_SAVEOFF", text: "Save and Log Off", fcode: "ZSVOFF", input: true, row: 2, col: 2, width: 16 })] })), { do: "press", id: "{ZSVOFF}" });
    savesAndLogsOff(screen(win({ elements: [el({ kind: "button", name: "BT_P", text: "", tooltip: "Post and log off", fcode: "ZPOFF", input: true, row: 2, col: 2, width: 4 })] })), { do: "press", id: "{ZPOFF}" });
    savesAndLogsOff(screen(win({ keys: [{ vkey: 17, key: "Shift+F5", text: "Sichern und Abmelden", tooltip: "", icon: "", enabled: true }] })), { do: "key", key: 17 });
    const ctrlS = screen(win({ keys: [{ vkey: 11, key: "Ctrl+S", text: "Save and Log Off", tooltip: "", icon: "", enabled: true }] }));
    savesAndLogsOff(ctrlS, { do: "key", key: 11 });
    savesAndLogsOff(ctrlS, { do: "okcode", value: "/11" });
    savesAndLogsOff(screen(win()), { do: "toolbar", id: "GRID", button: "Save and log off" });
  });
  test("the Log Off popup asks to save first: Yes and Enter refused; No logs off without saving; Cancel stays", () => {
    const pop = { ...LOGOFF_POPUP, elements: [el({ name: "T", text: "Do you want to save the changes before you log off?", row: 1, col: 2, width: 50 }), ...LOGOFF_POPUP.elements.filter((e) => e.kind === "button")] } as DiagWindow;
    const s = screen(win(), pop);
    savesAndLogsOff(s, { do: "press", id: "{OPT1}" });
    savesAndLogsOff(s, { do: "key", key: 0 });
    closesLogon(s, { do: "press", id: "{OPT2}" });
    expect(decide(logoffOnly, { do: "press", id: "{OPT2}" }, judge(s, { do: "press", id: "{OPT2}" }))).toEqual({ run: true });
    expect(judge(s, { do: "key", key: 12 })).toMatchObject({ risk: "navigate" });
  });
  test("a plain Log Off still runs once logging off is allowed, with writes off", () => {
    for (const [s, a] of [
      [screen(win(), LOGOFF_POPUP), { do: "press", id: "{OPT1}" }],
      [screen(win({ keys: [{ vkey: 15, key: "Shift+F3", text: "Log off", tooltip: "", icon: "", enabled: true }] })), { do: "key", key: 15 }],
    ] as [DiagScreen, Action][])
      expect(decide(logoffOnly, a, judge(s, a))).toEqual({ run: true });
  });
});

describe("Shift+F3 on SAP Easy Access logs off in any logon language (review of the S6(d) fix)", () => {
  test("a key text the word lists do not know (Japanese): still closes", () => {
    const easy = win({ keys: [{ vkey: 15, key: "Shift+F3", text: "ログオフ", tooltip: "", icon: "", enabled: true }] });
    closesLogon(japanese(easy), { do: "key", key: 15 });
    closesLogon(japanese(easy), { do: "okcode", value: "/15" });
  });
  test("Shift+F3 of a transaction or of a popup over Easy Access is Exit, as before", () => {
    const exit = [{ vkey: 15, key: "Shift+F3", text: "終了", tooltip: "", icon: "", enabled: true }];
    expect(judge(japanese(win({ program: "SAPMV45A", title: "受注照会", keys: exit })), { do: "key", key: 15 })).toMatchObject({ risk: "navigate" });
    const popup = win({ index: 1, modal: true, title: "選択", program: "SAPLSMTR_NAVIGATION", dynpro: "0200", keys: exit });
    expect(judge(japanese(win(), popup), { do: "key", key: 15 }).closes).toBeUndefined();
  });
});

describe("SAP's Log Off popup by where it is, not only by its words (review of v0.6.1, round 2)", () => {
  const order = win({ title: "Change Sales Order", program: "SAPMV45A" });
  const yesNo = (title: string, text: string, yes = "Yes", no = "No", lines = ["Unsaved data will be lost."]) =>
    win({
      index: 1,
      modal: true,
      title,
      program: "SAPLSPO1",
      dynpro: "0100",
      keys: [{ vkey: 12, key: "F12", text: "Cancel", tooltip: "", icon: "", enabled: true }],
      elements: [
        ...lines.map((t, i) => el({ name: `SPOP-DIAG${i}`, text: t, row: i, col: 2, width: 45 })),
        el({ name: "SPOP-TEXTLINE1", text, row: 2, col: 2, width: 45 }),
        el({ kind: "button", name: "SPOP-OPTION1", text: yes, fcode: "OPT1", input: true, row: 4, col: 2, width: 8 }),
        el({ kind: "button", name: "SPOP-OPTION2", text: no, fcode: "OPT2", input: true, row: 4, col: 12, width: 8 }),
      ],
    });
  test("unsaved data will be lost, under a title that only asks to confirm: Yes and Enter are taken as logging off", () => {
    for (const [lang, title, loss, text, yes, no] of [
      ["F", "Confirmer", "Les données non sauvegardées seront perdues.", "Voulez-vous continuer ?", "Oui", "Non"],
      ["S", "Confirmar", "Se perderán los datos no grabados.", "¿Desea continuar?", "Sí", "No"],
      ["D", "Bestätigen", "Nicht gesicherte Daten gehen verloren.", "Möchten Sie fortfahren?", "Ja", "Nein"],
      ["E", "Confirm", "Unsaved data will be lost.", "Do you want to continue?", "Yes", "No"],
    ] as const) {
      const s = { ...screen(order, yesNo(title, text, yes, no, [loss])), session: { system: "XYZ", client: "100", user: "U", language: lang } } as DiagScreen;
      closesLogon(s, { do: "press", id: "{OPT1}" });
      closesLogon(s, { do: "key", key: 0 });
      expect(judge(s, { do: "press", id: "{OPT1}" }).reason).toContain("taken as SAP's Log Off popup");
      expect(judge(s, { do: "key", key: 12 }).closes).toBeUndefined();
    }
  });
  test("unsaved data will be lost with no word for leaving the editing: taken as the Log Off popup; Exit Editing stays a discard", () => {
    closesLogon(screen(order, yesNo("Note", "Do you want to leave the system now?")), { do: "press", id: "{OPT1}" });
    const exitEditing = yesNo("Exit Editing", "Do you want to exit editing?");
    expect(judge(screen(order, exitEditing), { do: "press", id: "{OPT1}" })).toMatchObject({ risk: "navigate" });
  });
  test("any question over SAP Easy Access, in words the lists do not know", () => {
    const s = japanese(win(), yesNo("確認", "ログオフしますか?", "はい", "いいえ", []));
    closesLogon(s, { do: "press", id: "{OPT1}" });
    closesLogon(s, { do: "key", key: 0 });
    expect(judge(s, { do: "key", key: 12 }).closes).toBeUndefined();
    // answered by its keys only
    const keys = win({ index: 1, modal: true, title: "確認", program: "SAPMSDYP", dynpro: "0010", keys: [{ vkey: 0, key: "Enter", text: "続行", tooltip: "", icon: "", enabled: true }, { vkey: 12, key: "F12", text: "取消", tooltip: "", icon: "", enabled: true }], elements: [el({ name: "MESSTXT1", text: "ログオフしますか?", row: 0, col: 2, width: 40 })] });
    closesLogon(japanese(win(), keys), { do: "key", key: 0 });
    // a message over SAP Easy Access (Enter only) is acknowledged
    const message = win({ index: 1, modal: true, title: "System Messages", program: "SAPMSDYP", dynpro: "0010", keys: [{ vkey: 0, key: "Enter", text: "Continue", tooltip: "", icon: "", enabled: true }], elements: [el({ name: "MESSTXT1", text: "Maintenance tonight from 22:00.", row: 0, col: 2, width: 40 })] });
    expect(judge(screen(win(), message), { do: "key", key: 0 })).toMatchObject({ risk: "navigate" });
  });
  test("a question over SAP Easy Access that asks to write is that write, not a log-off", () => {
    for (const pop of [yesNo("Save changes", "Do you want to save the changes?", "Yes", "No", []), yesNo("Delete Favorites", "Do you really want to delete the favorite?", "Yes", "No", [])]) {
      const r = judge(screen(win(), pop), { do: "press", id: "{OPT1}" });
      expect(r).toMatchObject({ risk: "commit" });
      expect(r.closes).toBeUndefined();
      expect(decide(on, { do: "press", id: "{OPT1}" }, r)).toEqual({ run: true });
    }
  });
  test("messages and help over SAP Easy Access are acknowledged, not taken as the Log Off popup", () => {
    const cancel = { vkey: 12, key: "F12", text: "Cancel", tooltip: "", icon: "", enabled: true };
    const msg = (title: string, text: string, over: Partial<DiagWindow>) =>
      win({ index: 1, modal: true, title, program: "SAPMSDYP", dynpro: "0010", keys: [], elements: [el({ name: "MESSTXT1", text, row: 0, col: 2, width: 40 })], ...over });
    const cases: [DiagWindow, Action][] = [
      // System Messages (SM02): Continue and Cancel keys
      [msg("System Messages", "Maintenance tonight", { keys: [{ vkey: 0, key: "Enter", text: "Continue", tooltip: "", icon: "", enabled: true }, cancel] }), { do: "key", key: 0 }],
      // an Information popup with one Continue button, by Enter or the button
      [msg("Information", "System will be down at 22:00", { elements: [el({ name: "M", text: "System will be down at 22:00", row: 0, col: 2, width: 40 }), el({ kind: "button", name: "B1", text: "Continue", fcode: "OPT1", input: true, row: 3, col: 2, width: 8 })] }), { do: "key", key: 0 }],
      [msg("Information", "System will be down at 22:00", { elements: [el({ name: "M", text: "System will be down at 22:00", row: 0, col: 2, width: 40 }), el({ kind: "button", name: "B1", text: "Continue", fcode: "OPT1", input: true, row: 3, col: 2, width: 8 })] }), { do: "press", id: "{OPT1}" }],
      // Continue and Cancel buttons
      [yesNo("Information", "You have 3 new messages", "Continue", "Cancel", []), { do: "press", id: "{OPT1}" }],
      // F1 help (the Performance Assistant)
      [msg("Performance Assistant", "Transaction code", { program: "SAPLSHL2", keys: [cancel] }), { do: "key", key: 0 }],
    ];
    for (const [pop, a] of cases) {
      const r = judge(screen(win(), pop), a);
      expect(r.closes).toBeUndefined();
      expect(decide(off, a, r)).toEqual({ run: true });
    }
  });
  test("any popup the driver saw come from Back, Cancel or Exit on SAP Easy Access is SAP's Log Off popup", () => {
    const after = { after: "menu-leave" } as const;
    const okCancel = yesNo("Information", "Do you want to continue?", "OK", "Cancel", []);
    const s = screen(win(), okCancel);
    expect(judge(s, { do: "press", id: "{OPT1}" }).closes).toBeUndefined();
    const r = assessDiag(s, { do: "press", id: "{OPT1}" }, resolveTarget(s, { do: "press", id: "{OPT1}" }), after);
    expect(r).toMatchObject({ risk: "commit", closes: true });
    expect(r.reason).toContain("taken as SAP's Log Off popup");
    // one that asks to save too: refused whatever the policy
    const save = screen(win(), yesNo("Save changes", "Do you want to save the changes?", "Yes", "No", []));
    expect(() => assessDiag(save, { do: "press", id: "{OPT1}" }, resolveTarget(save, { do: "press", id: "{OPT1}" }), after)).toThrow(/would save and log off at once/);
    // over a transaction the hint does not apply
    const tx = screen(order, okCancel);
    expect(assessDiag(tx, { do: "press", id: "{OPT1}" }, resolveTarget(tx, { do: "press", id: "{OPT1}" }), after).closes).toBeUndefined();
  });
  test("an answer labelled Confirm or Bestätigen logs off; a question that confirms an order too is refused", () => {
    const keysOnly = (title: string, text: string, enter: string) =>
      win({ index: 1, modal: true, title, program: "SAPMSDYP", dynpro: "0010", toolbar: [{ vkey: 0, key: "Enter", text: enter, tooltip: "", icon: "", enabled: true }], keys: [{ vkey: 12, key: "F12", text: "Cancel", tooltip: "", icon: "", enabled: true }], elements: [el({ name: "MESSTXT1", text, row: 0, col: 2, width: 40 })] });
    closesLogon(screen(order, keysOnly("Log Off", "Do you want to log off?", "Confirm")), { do: "key", key: 0 });
    closesLogon(screen(order, keysOnly("Abmelden", "Wollen Sie sich abmelden?", "Bestätigen")), { do: "key", key: 0 });
    expect(() => judge(screen(order, yesNo("Log Off", "Confirm the production order and log off?", "Yes", "No", [])), { do: "press", id: "{OPT1}" })).toThrow(/would confirm and log off at once/);
  });
});

describe("SAP's Log Off popup in words the lists do not know (review of v0.6.1, round 2, after the fix)", () => {
  const order = win({ title: "Change Sales Order", program: "SAPMV45A" });
  const lang = (l: string, s: DiagScreen) => ({ ...s, session: { ...s.session, language: l } }) as DiagScreen;
  const pop = (title: string, lines: string[], yes = "Yes", no = "No", extra: DiagElement[] = []) =>
    win({
      index: 1,
      modal: true,
      title,
      program: "SAPLSPO1",
      dynpro: "0500",
      keys: [],
      elements: [
        ...lines.map((t, i) => el({ name: `SPOP-TEXTLINE${i + 1}`, text: t, row: 1 + i, col: 2, width: 60 })),
        el({ kind: "button", name: "SPOP-OPTION1", text: yes, fcode: "OPT1", input: true, row: 5, col: 2, width: 8 }),
        el({ kind: "button", name: "SPOP-OPTION2", text: no, fcode: "OPT2", input: true, row: 5, col: 12, width: 8 }),
        ...extra,
      ],
    });
  test("data will be lost, and the session or SAP is left (not the editing), over a transaction: Yes and Enter log off", () => {
    for (const [l, title, text, yes, no] of [
      ["S", "Finalizar sesión", "Se perderán los datos no grabados. ¿Desea finalizar la sesión?", "Sí", "No"],
      ["D", "Hinweis", "Nicht gesicherte Daten gehen verloren. Möchten Sie die Anmeldung beenden?", "Ja", "Nein"],
      ["D", "Sitzung beenden", "Nicht gesicherte Daten gehen verloren. Möchten Sie die Sitzung beenden?", "Ja", "Nein"],
      ["F", "Fin de session", "Les données non sauvegardées seront perdues. Voulez-vous terminer la session ?", "Oui", "Non"],
      ["E", "SAP", "Unsaved data will be lost. Do you want to close the session?", "Yes", "No"],
      ["E", "Exit SAP", "Unsaved data will be lost. Do you want to exit SAP?", "Yes", "No"],
      ["E", "Warning", "Unsaved data will be lost. Continue?", "Yes", "No"],
    ] as const) {
      const s = lang(l, screen(order, pop(title, [text], yes, no)));
      closesLogon(s, { do: "press", id: "{OPT1}" });
      closesLogon(s, { do: "key", key: 0 });
      expect(judge(s, { do: "press", id: "{OPT2}" }).closes).toBeUndefined();
    }
  });
  test("data will be lost, and it goes back, cancels or leaves the editing: a discard, as before", () => {
    for (const [l, title, lines] of [
      ["E", "Back", ["Data will be lost.", "Do you want to go back?"]],
      ["E", "Leave Transaction", ["Unsaved data will be lost.", "Do you want to leave?"]],
      ["E", "Exit Editing", ["Unsaved data will be lost."]],
      ["D", "Bearbeitung abbrechen", ["Nicht gesicherte Daten gehen verloren.", "Wollen Sie abbrechen?"]],
      ["D", "Bearbeitung beenden", ["Daten gehen verloren."]],
      ["F", "Quitter le traitement", ["Les données non sauvegardées seront perdues."]],
      ["S", "Finalizar tratamiento", ["Se perderán los datos no grabados."]],
    ] as const) {
      const s = lang(l, screen(order, pop(title, [...lines], "Yes", "No")));
      const r = judge(s, { do: "press", id: "{OPT1}" });
      expect(r).toMatchObject({ risk: "navigate" });
      expect(decide(off, { do: "press", id: "{OPT1}" }, r)).toEqual({ run: true });
    }
  });
  test("a question SAP wraps over several lines is read whole", () => {
    closesLogon(screen(order, pop("Confirm", ["Unsaved data will be", "lost. Do you want to log", "off?"])), { do: "press", id: "{OPT1}" });
    closesLogon(screen(order, pop("Note", ["Do you want to log", "off?"])), { do: "press", id: "{OPT1}" });
    closesLogon(lang("D", screen(order, pop("Bestätigen", ["Nicht gesicherte Daten gehen", "verloren. Möchten Sie fortfahren?"], "Ja", "Nein"))), { do: "press", id: "{OPT1}" });
  });
  test("data will be lost, with a box to tick, its text in a field, or answered by Enter alone: still taken", () => {
    const text = "Unsaved data will be lost. Do you want to continue?";
    closesLogon(screen(order, pop("Confirm", [text], "Yes", "No", [el({ kind: "checkbox", name: "CB", text: "Do not ask again", input: true, row: 4, col: 2, width: 20 })])), { do: "press", id: "{OPT1}" });
    const field = win({ index: 1, modal: true, title: "Confirm", program: "ZPOP", keys: [], elements: [el({ name: "T", text, input: true, row: 1, col: 2, width: 60 }), el({ kind: "button", name: "B1", text: "Yes", fcode: "OPT1", input: true, row: 3, col: 2, width: 8 })] });
    closesLogon(screen(order, field), { do: "press", id: "{OPT1}" });
    const enterOnly = win({ index: 1, modal: true, title: "Confirm", program: "ZPOP", keys: [{ vkey: 0, key: "Enter", text: "Yes", tooltip: "", icon: "", enabled: true }], elements: [el({ name: "T", text, row: 1, col: 2, width: 60 })] });
    closesLogon(screen(order, enterOnly), { do: "key", key: 0 });
  });
  test("the driver remembers Back on SAP Easy Access: the popup it brings is the Log Off popup; one after Back in a transaction is not", async () => {
    const okCancel = pop("Information", ["Do you want to continue?"], "OK", "Cancel");
    for (const [main, closes] of [
      [win(), true],
      [win({ ...order, keys: [{ vkey: 3, key: "F3", text: "Back", tooltip: "", icon: "", enabled: true }] }), undefined],
    ] as const) {
      let current = screen(main);
      const steps = new Map<number, number>();
      const conn = { n: 0, target: { host: "h", service: "3200" }, decoder: { screen: () => current, screens: () => new Map([[0, current]]) }, open: true, traffic: new Traffic(), steps, typed: new Map() };
      const host = {
        async request<T>(op: string): Promise<T> {
          const title = current.windows[0]?.title ?? "";
          if (op === "windows") return { windows: [{ hwnd: 1, kind: "session", title, foreground: true }] } as T;
          if (op === "area") return { windows: [{ hwnd: 1, kind: "session", title, area: [8, 128, 1264, 837], controls: [] }] } as T;
          // SAP answers F3 with the popup
          if (op === "act") {
            current = screen(main, okCancel);
            steps.set(0, (steps.get(0) ?? 0) + 1);
          }
          return {} as T;
        },
        close() {},
      };
      const d = new DiagDriver({ id: "sapgui:diag:0:0", surface: "sapgui" } as never, conn as never, 0, host as never, { bound: new Map(), live: () => true, env: { SAP_DIAG_REQUEST_MS: "50" } });
      expect(decide(off, { do: "key", key: 3 }, await d.assess({ do: "key", key: 3 })).run).toBe(true);
      await d.act({ do: "key", key: 3 });
      const r = await d.assess({ do: "press", id: "{OPT1}" });
      expect(r.closes).toBe(closes);
      // SAP's next screen: the popup is no longer known to come from Back
      current = screen(main, okCancel);
      steps.set(0, (steps.get(0) ?? 0) + 1);
      expect((await d.assess({ do: "press", id: "{OPT1}" })).closes).toBeUndefined();
    }
  });
});
