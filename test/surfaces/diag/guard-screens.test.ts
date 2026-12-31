/**
 * The DIAG method's guard on screens and buttons that have a rule of their own, the rules of the scripting and
 * Web GUI surfaces (surfaces/sapgui/assess.ts): a screen that only displays, a button that starts a search, a message
 * popup, the value help's Restrict Value Range popup, and the ABAP Debugger, which is read and never driven.
 * Synthetic screens, no SAP GUI.
 */
import { describe, expect, test } from "bun:test";
import { decide, policyFromEnv } from "../../../src/guard/guard.js";
import type { Action } from "../../../src/core/types.js";
import type { DiagElement, DiagKey, DiagScreen, DiagWindow } from "../../../src/surfaces/diag/decoder/index.js";
import { assessDiag, resolveTarget } from "../../../src/surfaces/diag/index.js";
import { fakeDriver, screen, sent, win } from "./fake-driver.js";

/**
 * On a screen that only displays (its title says so and it offers no Save), a toolbar button or a button of the
 * body that does not say it acts moves to another view: the rule of the scripting surface (surfaces/sapgui/assess.ts
 * displayButton). Round 1 on S/4 (MD-03): BP's "Company Code" in "Display Organization" was refused as a write
 * with writes off. A commit word, an act word, or a screen that offers Save keeps it a write.
 */
describe("a screen that only displays", () => {
  const key = (vkey: number, k: string, text: string, enabled = true): DiagKey => ({ vkey, key: k, text, tooltip: "", icon: "", enabled });
  const screen = (title: string, keys: DiagKey[]): DiagScreen =>
    ({ mode: 0, step: 1, session: { language: "E", tcode: "BP" }, windows: [{ index: 0, modal: false, title, program: "SAPLBUS_LOCATOR", dynpro: "3000", guiStatus: "", guiStatusProgram: "", size: { rows: 17, cols: 124 }, menus: [], toolbar: keys, keys: [], keysRead: true, elements: [], tabstrips: [], tables: [], controls: [], containers: [] } as unknown as DiagWindow] }) as DiagScreen;
  const assess = (s: DiagScreen, id: string) => assessDiag(s, { do: "press", id }, resolveTarget(s, { do: "press", id }));

  describe("a button on a screen that only displays", () => {
    test("navigates", () => {
      const s = screen("Display Organization: 17300031", [key(26, "Ctrl+F2", "Company Code"), key(11, "Ctrl+S", "Save", false)]);
      expect(assess(s, "Company Code")).toMatchObject({ risk: "navigate", reason: expect.stringContaining("only displays") });
    });
    test("a change screen, an offered Save, or a word that acts keep it a write", () => {
      expect(assess(screen("Change Organization: 17300031", [key(26, "Ctrl+F2", "Company Code")]), "Company Code").risk).toBe("commit");
      expect(assess(screen("Display Organization: 17300031", [key(26, "Ctrl+F2", "Company Code"), key(11, "Ctrl+S", "Save")]), "Company Code").risk).toBe("commit");
      expect(assess(screen("Display Organization: 17300031", [key(26, "Ctrl+F2", "Execute")]), "Execute").risk).toBe("commit");
      // No keys read: nothing proves the screen offers no Save.
      const bare = screen("Display Organization: 17300031", []);
      (bare.windows[0] as DiagWindow).elements = [{ kind: "button", name: "", text: "Company Code", fcode: "ZCC", row: 1, col: 1, width: 12, input: true, hidden: false, path: [], etype: 115 } as never];
      expect(assess(bare, "{ZCC}").risk).toBe("commit");
    });
  });

  test("a push button in the body: its words decide before a safe function code an application may reuse", () => {
    const press = (fcode: string, text: string) => {
      const s = screen("Change Organization: 17300031", []);
      (s.windows[0] as DiagWindow).elements = [{ kind: "button", name: "", text, fcode, row: 1, col: 1, width: 12, input: true, hidden: false, path: [], etype: 115 } as never];
      return assess(s, `{${fcode}}`).risk;
    };
    for (const fcode of ["PICK", "ENTR", "BACK"]) for (const text of ["Print", "Settle", "Assign"]) expect([fcode, text, press(fcode, text)]).toEqual([fcode, text, "commit"]);
    for (const [fcode, text] of [["PICK", "Choose"], ["PICK", "Details"], ["ENTR", "Continue"], ["BACK", "Back"], ["PICK", ""]] as const) expect([fcode, text, press(fcode, text)]).toEqual([fcode, text, "navigate"]);
  });

  describe("a screen that only displays, its keys not read whole", () => {
    // Save is a function key (Ctrl+S): when the keys were cut short (the budget, a damaged entry) or bytes were lost, a
    // missing Save proves nothing, and the button stays a write (as F8's rule in assessKey).
    const shown = () => screen("Display Organization: 17300031", [key(26, "Ctrl+F2", "Company Code")]);
    test("keys cut short, a damaged screen, or menu entries not read: a write", () => {
      const cut = shown();
      delete (cut.windows[0] as DiagWindow).keysRead;
      expect(assess(cut, "Company Code").risk).toBe("commit");
      expect(assess({ ...shown(), damaged: true }, "Company Code").risk).toBe("commit");
      expect(assess({ ...shown(), unread: ["menu entries (2)"] }, "Company Code").risk).toBe("commit");
      expect(assess(shown(), "Company Code").risk).toBe("navigate");
    });
  });
});

/**
 * BP's locator "Start" (BUS_LOCA_SRCH01-GO) only runs the search of the Find tab. Scripting and Web GUI
 * take a button named as the start of a search (guard/words.ts searchButton) as navigation unless its text
 * says it acts; the DIAG method treated it as a write, and with writes off S/4's MD-03 stopped there
 * (live 2026-11-25). The same rule, by the same SAP name, on the DIAG method. A commit word or a word
 * that acts still wins, and a button named otherwise is still a write.
 */
describe("a search button by its SAP name", () => {
  const el = (e: Partial<DiagElement>): DiagElement => ({ kind: "button", text: "", width: 6, input: true, hidden: false, path: [], etype: 116, row: 6, col: 23, name: "", ...e }) as DiagElement;
  const screen = (elements: DiagElement[], language = "E"): DiagScreen =>
    ({ mode: 0, step: 1, session: { system: "S4H", client: "300", user: "U", language, tcode: "BP" }, windows: [{ index: 0, modal: false, title: "Maintain Business Partner", program: "SAPLBUS_LOCATOR", dynpro: "3000", guiStatus: "", guiStatusProgram: "", size: { rows: 17, cols: 124 }, menus: [], toolbar: [], keys: [], elements, tabstrips: [], tables: [], controls: [], containers: [] } as unknown as DiagWindow] }) as DiagScreen;
  const assess = (s: DiagScreen, id: string) => assessDiag(s, { do: "press", id }, resolveTarget(s, { do: "press", id }));

  test("BP's Start navigates, by function code or name, in any logon language", () => {
    const start = el({ name: "BUS_LOCA_SRCH01-GO", text: "Start", fcode: "BUS_LOCATOR_SRCH_GO" });
    expect(assess(screen([start]), "{BUS_LOCATOR_SRCH_GO}")).toMatchObject({ risk: "navigate", reason: expect.stringContaining("starts a search") });
    expect(assess(screen([start]), "BUS_LOCA_SRCH01-GO").risk).toBe("navigate");
    expect(assess(screen([{ ...start, tooltip: "Suche" }], "D"), "{BUS_LOCATOR_SRCH_GO}").risk).toBe("navigate");
  });
  test("a text that acts or commits wins; other names stay writes", () => {
    expect(assess(screen([el({ name: "Z_PROC-GO", text: "Post", fcode: "ZGO" })]), "{ZGO}").risk).toBe("commit");
    expect(assess(screen([el({ name: "Z_JOB-GO", text: "Execute", fcode: "ZGO" })]), "{ZGO}").risk).toBe("commit");
    expect(assess(screen([el({ name: "BUS_LOCA_SRCH01-CLEAR", text: "Delete Search Field Contents", fcode: "BUS_LOCATOR_SRCH_CLE" })]), "{BUS_LOCATOR_SRCH_CLE}").risk).toBe("commit");
    expect(assess(screen([el({ name: "POST_GO_LIVE", text: "Live", fcode: "ZLIVE" })]), "{ZLIVE}").risk).toBe("commit");
  });
});

/**
 * The Enter key of a message popup (an error, warning or information shown in a popup: message lines, no
 * input, no button in its body) only acknowledges the message, also when SAP GUI labels it "Confirm": the
 * rule of the scripting and Web GUI surfaces (surfaces/sapgui/assess.ts isMessagePopup). Seen live in MI24 with
 * SAP_WRITE=off (2026-11-25): the "Error" popup "Which items are to be printed?" offered only "Confirm",
 * the guard refused it as a write, and the run could not go on. Anything else on such a popup, and any
 * popup that asks or takes input, is judged as before.
 */
describe("the Enter key of a message popup", () => {
  function el(e: Partial<DiagElement> & { name: string; row: number; col: number }): DiagElement {
    return { kind: "field", text: "", width: 10, input: false, hidden: false, path: [], etype: 130, ...e } as DiagElement;
  }

  function win(over: Partial<DiagWindow>): DiagWindow {
    return {
      index: 0,
      modal: false,
      title: "Physical Inventory List",
      program: "RM07IDIFH",
      dynpro: "1000",
      guiStatus: "",
      guiStatusProgram: "",
      size: { rows: 20, cols: 156 },
      menus: [],
      toolbar: [],
      keys: [{ vkey: 11, key: "Ctrl+S", text: "Save", tooltip: "", icon: "", enabled: true }],
      elements: [],
      tabstrips: [],
      tables: [],
      controls: [],
      containers: [],
      ...over,
    } as DiagWindow;
  }

  const messagePopup = (title: string, text: string, extra: DiagElement[] = []): DiagWindow =>
    win({
      index: 1,
      modal: true,
      title,
      program: "SAPMSDYP",
      dynpro: "0010",
      toolbar: [
        { vkey: 0, key: "Enter", text: "Confirm", tooltip: "", icon: "", enabled: true },
        { vkey: 1, key: "F1", text: "Help", tooltip: "", icon: "", enabled: true },
      ],
      keys: [{ vkey: 12, key: "F12", text: "Cancel", tooltip: "", icon: "", enabled: true }],
      elements: [el({ name: "IK1", text: "@1B\\QError message@", row: 0, col: 0, width: 4 }), el({ name: "MESSTXT1", text, row: 0, col: 5, width: 50 }), ...extra],
    });

  const screen = (popup: DiagWindow): DiagScreen => ({ mode: 0, step: 1, session: { system: "ABA", client: "800", user: "U", language: "E" }, windows: [win({}), popup] }) as DiagScreen;
  const risk = (s: DiagScreen, a: Action) => assessDiag(s, a, resolveTarget(s, a)).risk;

  test("acknowledges an error, also when labelled Confirm", () => {
    const s = screen(messagePopup("Error", "Which items are to be printed?"));
    expect(risk(s, { do: "key", key: 0 })).toBe("navigate");
    expect(assessDiag(s, { do: "key", key: 0 }).reason).toContain("acknowledges the message");
    expect(risk(s, { do: "press", id: "Confirm" })).toBe("navigate");
    expect(risk(s, { do: "okcode", value: "" })).toBe("navigate");
  });
  test("Save on it stays a write", () => {
    const s = screen(messagePopup("Error", "Which items are to be printed?"));
    expect(risk(s, { do: "key", key: 11 })).toBe("commit");
  });
  test("a message that names a write is not acknowledged blindly", () => {
    expect(risk(screen(messagePopup("Information", "Do you want to post the document?")), { do: "key", key: 0 })).toBe("commit");
    expect(risk(screen(messagePopup("Save document", "Continue?")), { do: "key", key: 0 })).toBe("commit");
  });
  test("a popup with input or a button in its body is a dialog, not a message", () => {
    const withField = messagePopup("Error", "Which items are to be printed?", [el({ name: "ZFIELD", input: true, row: 1, col: 5 })]);
    expect(risk(screen(withField), { do: "key", key: 0 })).toBe("commit");
    const withButton = messagePopup("Error", "Which items are to be printed?", [el({ kind: "button", name: "B1", text: "Print", fcode: "PRNT", input: true, row: 2, col: 5 })]);
    expect(risk(screen(withButton), { do: "key", key: 0 })).toBe("commit");
    const withBox = messagePopup("Error", "Which items are to be printed?", [el({ kind: "checkbox", name: "C1", text: "All", input: true, row: 2, col: 5 })]);
    expect(risk(screen(withBox), { do: "key", key: 0 })).toBe("commit");
  });
  test("the main window's Confirm is judged as before", () => {
    const s = { mode: 0, step: 1, session: { system: "ABA", client: "800", user: "U", language: "E" }, windows: [win({ toolbar: [{ vkey: 0, key: "Enter", text: "Confirm", tooltip: "", icon: "", enabled: true }], elements: [el({ name: "MESSTXT1", text: "x", row: 0, col: 0 })] })] } as DiagScreen;
    expect(risk(s, { do: "key", key: 0 })).toBe("commit");
  });
});

/**
 * Field test of 2026-12-12 (F1), on the DIAG method: a value help's "Restrict Value Range" popup lists the search
 * help's fields ("Deletion flag") with a "Multiple selection" button each, and its field names were read as a question,
 * so Continue (Enter) was refused with SAP_WRITE=off. The popup is recognised by the value help's program (SAPLSDH4) or
 * its "Maximum No. of Hits" field; the same layout under another program is still read. Synthetic screens.
 */
describe("DIAG: a value help's Restrict Value Range popup", () => {
  const off = policyFromEnv({ SAP_WRITE: "off" });
  const key = (vkey: number, k: string, text: string): DiagKey => ({ vkey, key: k, text, tooltip: "", icon: "", enabled: true });
  const el = (e: Partial<DiagElement> & { row: number; col: number }): DiagElement => ({ kind: "field", name: "", text: "", width: 20, input: false, hidden: false, path: [], etype: 130, ...e }) as DiagElement;
  const win = (over: Partial<DiagWindow>): DiagWindow =>
    ({ index: 0, modal: false, title: "Customer Display: Initial Screen", program: "SAPMF02D", dynpro: "0106", guiStatus: "A", guiStatusProgram: "SAPMF02D", size: { rows: 30, cols: 120 }, menus: [], toolbar: [], keys: [], elements: [], tabstrips: [], tables: [], controls: [], containers: [], ...over }) as DiagWindow;

  const FIELDS = ["Search term", "Country", "Postal Code", "City", "Name", "Customer", "Deletion flag"];

  function screen(program = "SAPLSDH4", maxRecords = true, extra: DiagElement[] = []): DiagScreen {
    const elements: DiagElement[] = [
      ...(maxRecords ? [el({ kind: "label", text: "Restrict number to", row: 2, col: 1 }), el({ name: "DDSHF4CTRL-MAXRECORDS", text: "500", input: true, row: 2, col: 24 })] : []),
      ...FIELDS.flatMap((f, i) => [
        el({ name: "G_SELFLD_TAB-KEYWORD", text: f, row: 4 + i, col: 1 }),
        el({ name: "G_SELFLD_TAB-LOW", input: true, row: 4 + i, col: 24 }),
        el({ kind: "button", name: "G_SELFLD_TAB-MORE", text: "", tooltip: "Multiple selection", input: true, width: 2, row: 4 + i, col: 56 }),
      ]),
      ...extra,
    ];
    const popup = win({ index: 1, modal: true, title: "Restrict Value Range", program, dynpro: "0200", toolbar: [key(0, "Enter", "Continue"), key(2, "F2", "Selection options")], keys: [key(12, "F12", "Cancel")], elements });
    return { mode: 0, step: 1, session: { system: "ABC", client: "800", user: "U", language: "E", tcode: "XD03" }, windows: [win({}), popup] } as unknown as DiagScreen;
  }
  const runs = (s: DiagScreen, action: Action): boolean => decide(off, action, assessDiag(s, action, resolveTarget(s, action))).run;

  test("Continue (Enter) runs with writes off, by the value help's program or its hits field", () => {
    expect(runs(screen(), { do: "key", key: 0 })).toBe(true);
    expect(runs(screen("SAPLSDH4", false), { do: "key", key: 0 })).toBe(true);
    expect(runs(screen("ZPOPUP", true), { do: "key", key: 0 })).toBe(true);
  });
  test("the same layout under another program is still read: Continue stays a write", () => {
    expect(runs(screen("ZPOPUP", false), { do: "key", key: 0 })).toBe(false);
  });
  test("a value in a field or dropdown of any other popup is still read: Continue stays a write", () => {
    // Only the value help's own popup is exempt: elsewhere a field or dropdown may pick what Continue does.
    for (const value of [
      el({ kind: "dropdown", name: "Z-ACTION", text: "Delete all items", input: true, row: 2, col: 12 }),
      el({ kind: "dropdown", name: "Z-ACTION", text: "Post documents", input: true, row: 2, col: 12 }),
      el({ name: "Z-ACTION", text: "Delete all items", input: true, row: 2, col: 12 }),
    ]) {
      const popup = win({ index: 1, modal: true, title: "Choose Action", program: "ZPOP", dynpro: "0100", toolbar: [key(0, "Enter", "Continue")], elements: [el({ kind: "label", text: "Action", row: 2, col: 1 }), value, el({ kind: "button", name: "Z-OK", text: "OK", input: true, width: 4, row: 4, col: 1 })] });
      const s = { mode: 0, step: 1, session: { system: "ABC", client: "800", user: "U", language: "E", tcode: "ZPOP" }, windows: [win({ program: "ZPOP" }), popup] } as unknown as DiagScreen;
      expect(runs(s, { do: "key", key: 0 })).toBe(false);
    }
  });
});

/**
 * The ABAP Debugger on the DIAG method: read, never driven, with writes on or off (as in Web GUI). The new debugger
 * (RSTPDAMAIN) and the classic one (SAPMSSY3) take Enter, F8 Continue, a value typed into a variable or a tab that
 * runs a script: each changes what the stopped step saves, and this method has no allow list for them.
 * Synthetic screens, no SAP GUI.
 */
describe("the ABAP Debugger on the DIAG method", () => {
  const key = (vkey: number, k: string, text: string): DiagKey => ({ vkey, key: k, text, tooltip: "", icon: "", enabled: true });
  const KEYS = [key(0, "Enter", ""), key(5, "F5", "Single Step"), key(8, "F8", "Continue")];
  const VAR = { kind: "field", name: "DYNP_VARS-WA_QUICK_VAR_LINE_1-VARVALUE", text: "100", row: 4, col: 10, width: 20, input: true, hidden: false, path: [], etype: 130 } as never;

  const debuggerScreen = (program: string, title = "ABAP Debugger (1) (Exclusive)") => screen([win({ program, title, dynpro: "0100", keys: KEYS, elements: [VAR] })]);

  for (const [name, program] of [
    ["new", "RSTPDAMAIN"],
    ["classic", "SAPMSSY3"],
  ] as const) {
    test(`${name} debugger: every action is refused before any input, with what to do`, async () => {
      const f = fakeDriver(debuggerScreen(program));
      for (const action of [
        { do: "key", key: 8 },
        { do: "key", key: 0 },
        { do: "set", id: "DYNP_VARS-WA_QUICK_VAR_LINE_1-VARVALUE", value: "1" },
        { do: "okcode", value: "/n" },
      ]) {
        await expect(f.d.assess(action as never)).rejects.toThrow("ABAP Debugger");
        await expect(f.d.act(action as never)).rejects.toThrow("only reads it");
      }
      expect(sent(f)).toEqual([]);
    });
  }

  test("by its title when the program is not read", () => {
    expect(() => assessDiag(debuggerScreen("", "ABAP Debugger (2)"), { do: "key", key: 8 })).toThrow("ABAP Debugger");
  });

  test("another screen is judged as before", () => {
    expect(assessDiag(debuggerScreen("SAPMV45A", "Change Sales Order"), { do: "key", key: 5 }).risk).toBe("commit");
    expect(assessDiag(debuggerScreen("SAPMV45A", "Change Sales Order"), { do: "set", id: "DYNP_VARS-WA_QUICK_VAR_LINE_1-VARVALUE", value: "1" }).risk).toBe("navigate");
  });
});
