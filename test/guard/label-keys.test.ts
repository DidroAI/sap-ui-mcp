/**
 * A key in a label: a key at the end of a label is the key, not a word ("Expand Items Ctrl+F3" only expands), and a
 * Save key there is Save in every language ("Weiter Strg+S"). S/4HANA's Web GUI writes a button's key as
 * "Company Code  ((Ctrl+F2))" and adds screen-reader words: the reader takes them off, and a key reaches its button in
 * that form. Synthetic screens only.
 */
import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../../src/guard/action.js";
import { decide } from "../../src/guard/guard.js";
import { labelKey, safeText, withoutShortcut } from "../../src/guard/safe-text.js";
import type { DiagScreen, DiagWindow } from "../../src/surfaces/diag/decoder/index.js";
import { assessDiag, resolveTarget } from "../../src/surfaces/diag/index.js";
import type { Screen } from "../../src/surfaces/sapgui/facts.js";
import { assessAction } from "../../src/surfaces/webgui/assess.js";
import { buttonLine, shortcutText } from "../../src/surfaces/webgui/labels.js";
import { btn, guiRuns, lines, off, rateGui as gui, rateWeb as web, webRuns } from "../helpers/guard-screens.js";

// ---- a key after a space at the end of a label (benchmark gate, P3) --------------------------------------------------

// Over-refusals with writes off found by the benchmark gate (2026-12-07, P3): ME23N's item area button "Expand Items
// Ctrl+F3" (its key after a space, no parentheses) was refused: "F3" beside the safe word. A key at the end of a label
// is the key, not a word.

describe("a key combination at the end of a label, without parentheses (P3)", () => {
  test("is taken off the label; a word with a plus sign is not", () => {
    expect(withoutShortcut("Expand Items Ctrl+F3")).toBe("Expand Items");
    expect(withoutShortcut("Display Ctrl+Shift+F7")).toBe("Display");
    expect(withoutShortcut("Collapse Header Ctrl+F5")).toBe("Collapse Header");
    expect(withoutShortcut("Display   (F7)")).toBe("Display");
    expect(withoutShortcut("Copy+Paste")).toBe("Copy+Paste");
    expect(withoutShortcut("Ctrl+F3")).toBe("Ctrl+F3");
    expect(safeText("EN", "Expand Items Ctrl+F3")).toBe(true);
  });

  const me23n = (text: string, tip = ""): Screen => {
    const b = btn("wnd[0]/usr/subSUB0:SAPLMEGUI:0010/subSUB1:SAPLMEVIEWS:4001/btnDYN_4000-BUTTON", text, tip);
    return { transaction: "ME23N", program: "SAPLMEGUI", screen: "0014", language: "EN", activeWindow: "wnd[0]", windows: [{ id: "wnd[0]", title: "Standard PO 4500000001", controls: [btn("wnd[0]/tbar[0]/btn[3]", "", "Back   (F3)"), b] }] };
  };
  const press = { do: "press", id: "btnDYN_4000-BUTTON" } as const;
  test("SAP GUI: ME23N's Expand Items Ctrl+F3 runs with writes off, as text or tooltip", () => {
    expect(guiRuns(me23n("Expand Items Ctrl+F3"), press)).toBe(true);
    expect(guiRuns(me23n("", "Expand Items Ctrl+F3"), press)).toBe(true);
    expect(guiRuns(me23n("Collapse Item Details Ctrl+F7"), press)).toBe(true);
  });
  test("SAP GUI: a word that writes stays a write; Ctrl+S after a space is Save", () => {
    expect(gui(me23n("Expand Items and Post Ctrl+F3"), press).risk).toBe("commit");
    expect(gui(me23n("Display Ctrl+S"), press).risk).toBe("commit");
    expect(gui(me23n("Release Ctrl+F3"), press).risk).toBe("commit");
  });
  test("Web GUI: the same label", () => {
    const view = (label: string) =>
      lines(
        "TRANSACTION ME23N  PROGRAM SAPLMEGUI  SCREEN 14  SYSTEM XYZ (100) host",
        'WINDOW wnd[0]  "Standard PO 4500000001"',
        "wnd[0]/tbar[0]/okcd  command-field",
        "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
        `wnd[0]/usr/subSUB0:SAPLMEGUI:0010/subSUB1:SAPLMEVIEWS:4001/btnDYN_4000-BUTTON  button  ${label}`,
      );
    const id = "wnd[0]/usr/subSUB0:SAPLMEGUI:0010/subSUB1:SAPLMEVIEWS:4001/btnDYN_4000-BUTTON";
    expect(webRuns(view("Expand Items Ctrl+F3"), { do: "press", id })).toBe(true);
    expect(web(view("Expand Items and Post Ctrl+F3"), { do: "press", id }).risk).toBe("commit");
  });
});

// ---- a Save key at the end of a label, in every language SHORTCUT reads (review of #111) -----------------------------

describe("a Save key at the end of a label is Save, with or without parentheses, in each language", () => {
  const ID = "wnd[0]/usr/subSUB0:SAPLMEGUI:0010/subSUB1:SAPLMEVIEWS:4001/btnDYN_4000-BUTTON";
  const me23n = (language: string, text: string, tip = "", id = ID): Screen => ({
    transaction: "ME23N",
    program: "SAPLMEGUI",
    screen: "0014",
    language,
    activeWindow: "wnd[0]",
    windows: [{ id: "wnd[0]", title: "Normalbestellung 4500000001", controls: [btn("wnd[0]/tbar[0]/btn[3]", "", "Zurück   (F3)"), btn(id, text, tip)] }],
  });
  const SAVES: [string, string, string][] = [
    ["DE", "Anzeigen Strg+S", ""],
    ["DE", "", "Anzeigen Strg+S"],
    ["DE", "Anzeigen", "Anzeigen Strg+S"],
    ["DE", "Anzeigen (Strg+S)", ""],
    ["DE", "Anzeigen Control+S", ""],
    ["EN", "Display Ctrl+S", "Display"],
    ["EN", "Display", "Display Ctrl+S"],
  ];
  test("SAP GUI: a body button", () => {
    for (const [lang, text, tip] of SAVES) expect([text, tip, gui(me23n(lang, text, tip), { do: "press", id: ID }).risk]).toEqual([text, tip, "commit"]);
  });
  test("SAP GUI: an application toolbar button (\"Weiter Strg+S\")", () => {
    const id = "wnd[0]/tbar[1]/btn[40]";
    expect(gui(me23n("DE", "Weiter Strg+S", "", id), { do: "press", id }).risk).toBe("commit");
    expect(guiRuns(me23n("DE", "Anzeigen Strg+F3", "", id), { do: "press", id })).toBe(true);
  });
  test("SAP GUI: another key after a space still runs", () => {
    expect(guiRuns(me23n("DE", "Positionen aufklappen Strg+F3"), { do: "press", id: ID })).toBe(true);
    expect(guiRuns(me23n("DE", "Anzeigen Umsch+F3"), { do: "press", id: ID })).toBe(true);
  });
  test("Web GUI", () => {
    const view = (label: string) => lines("TRANSACTION ME23N  PROGRAM SAPLMEGUI  SCREEN 14  SYSTEM XYZ (100) host", 'WINDOW wnd[0]  "Standard PO 4500000001"', "wnd[0]/tbar[0]/okcd  command-field", "wnd[0]/tbar[0]/btn[3]  button  Back (F3)", `${ID}  button  ${label}`);
    expect(web(view("Display Ctrl+S"), { do: "press", id: ID }).risk).toBe("commit");
    expect(web(view("Anzeigen Strg+S"), { do: "press", id: ID }, "DE").risk).toBe("commit");
    expect(web(view("Afficher Maj+Ctrl+S"), { do: "press", id: ID }, "FR").risk).not.toBe("read");
    expect(webRuns(view("Display Ctrl+F3"), { do: "press", id: ID })).toBe(true);
  });
  test("DIAG: a button in the body", () => {
    const d = (text: string, tooltip = ""): DiagScreen =>
      ({
        mode: 0,
        step: 1,
        session: { language: "D", tcode: "ME23N" },
        windows: [
          {
            index: 0, modal: false, title: "Normalbestellung 4500000001", program: "SAPLMEGUI", dynpro: "0014", guiStatus: "", guiStatusProgram: "", size: { rows: 17, cols: 124 }, menus: [], toolbar: [], keys: [], tabstrips: [], tables: [], controls: [], containers: [],
            elements: [{ kind: "button", name: "DYN_4000-BUTTON", text, tooltip, fcode: "ZX", row: 1, col: 1, width: 20, input: true, hidden: false, path: [], etype: 115 }],
          },
        ] as unknown as DiagWindow[],
      }) as DiagScreen;
    const p = normalizeAction({ do: "press", id: "{ZX}" });
    const risk = (s: DiagScreen) => assessDiag(s, p, resolveTarget(s, p)).risk;
    expect(risk(d("Anzeigen Strg+S"))).toBe("commit");
    expect(risk(d("Anzeigen", "Anzeigen Strg+S"))).toBe("commit");
    expect(risk(d("Anzeigen (Strg+S)"))).toBe("commit");
    expect(risk(d("Positionen aufklappen Strg+F3"))).toBe("navigate");
  });
  test("labelKey: the key withoutShortcut takes off, in SAP's English", () => {
    expect(["Anzeigen Strg+S", "Display (Ctrl+S)", "Anzeigen Umsch+F3", "Back   (F3)", "Afficher Maj+F3", "Expand Items Ctrl+F3", "Display", "Copy+Paste"].map(labelKey)).toEqual(["Ctrl+S", "Ctrl+S", "Shift+F3", "F3", "Shift+F3", "Ctrl+F3", undefined, undefined]);
  });
});

// ---- S/4HANA's button names in Web GUI -------------------------------------------------------------------------------

// Live run of 2026-11-23 (NOTES P5, P10): S/4 Web GUI button names "Company Code  ((Ctrl+F2))", "Enter Emphasized
// ((Enter))" and a menu button's screen-reader hint.

describe("Web GUI button lines of S/4HANA 2025", () => {
  test("a tooltip that is only the shortcut joins the name", () => {
    expect(buttonLine("btn[26]  button  Company Code  ((Ctrl+F2))")).toBe("btn[26]  button  Company Code (Ctrl+F2)");
    expect(buttonLine("wnd[0]/tbar[1]/btn[37]  button  Header Output Preview  ((Ctrl+Shift+F1))")).toBe("wnd[0]/tbar[1]/btn[37]  button  Header Output Preview (Ctrl+Shift+F1)");
    expect(buttonLine("btn[12]  button  Cancel  ((Escape))")).toBe("btn[12]  button  Cancel (Escape)");
  });
  test("the screen-reader word of an emphasized button goes", () => {
    expect(buttonLine("btn[0]  button  Enter Emphasized  ((Enter))")).toBe("btn[0]  button  Enter (Enter)");
    expect(buttonLine("btn[11]  button  Save Emphasized  ((Ctrl+S))")).toBe("btn[11]  button  Save (Ctrl+S)");
  });
  test("a menu button's screen-reader hint gives way to its tooltip", () => {
    expect(buttonLine("wnd[0]/usr/cntlGRID/shellcont/shell/&MB_FILTER  button  Press Enter to trigger an action and Arrow Down to open the menu.  (Set Filter...)")).toBe(
      "wnd[0]/usr/cntlGRID/shellcont/shell/&MB_FILTER  button  Set Filter...",
    );
  });
  test("the reader's notes stay; ECC lines and other lines are unchanged", () => {
    expect(buttonLine('btn[9]  button  Locator On/Off  ((F9))  (behind ">>")  (greyed out: SAP does not offer it now)')).toBe('btn[9]  button  Locator On/Off (F9)  (behind ">>")  (greyed out: SAP does not offer it now)');
    for (const l of [
      "btn[3]  button  Back (F3)",
      "btn[5]  button  PO History  (Purchase Order History (F5))",
      "btn[30]  button  Sort (Ascending)",
      'txtX  field  Note = "Emphasized  ((Enter))"  (edit)',
      "btn[1]  button  Emphasized",
    ])
      expect(buttonLine(l)).toBe(l);
  });
  test("the shortcut a name carries, in every form", () => {
    expect(shortcutText("Back (F3)")).toBe("F3");
    expect(shortcutText("Company Code  ((Ctrl+F2))")).toBe("Ctrl+F2");
    expect(shortcutText("PO History  (Purchase Order History (F5))")).toBe("F5");
    expect(shortcutText('Save As Template  (Saves Current Selection as Template (Ctrl+F10))  (behind ">>")')).toBe("Ctrl+F10");
    expect(shortcutText("Save (Ctrl+S)  (greyed out: SAP does not offer it now)")).toBe("Ctrl+S");
    expect(shortcutText("Sort (Ascending)")).toBeUndefined();
    expect(shortcutText("Type (A)")).toBeUndefined();
  });
});

describe("Web GUI: a key reaches its button in S/4's \"((key))\" form (MD-03, BP display)", () => {
  const EN = { language: "EN" };
  const BP = (name: string) =>
    lines(
      "TRANSACTION BP  PROGRAM SAPLBUS_LOCATOR  SCREEN 3000",
      'WINDOW wnd[0]  "Display Organization: 17300031, role Supplier (Fin.Accounting)"',
      "wnd[0]/tbar[0]/okcd  command-field",
      "wnd[0]/tbar[0]/btn[0]  button  Enter (Enter)",
      "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
      "wnd[0]/tbar[1]/btn[6]  button  Switch Between Display and Change  ((F6))",
      `wnd[0]/tbar[1]/btn[26]  button  ${name}`,
    );
  test("as the reader now prints it, and as it was printed before", () => {
    for (const view of [BP("Company Code (Ctrl+F2)"), BP("Company Code  ((Ctrl+F2))")]) {
      const a = assessAction({ do: "key", key: "Ctrl+F2" }, view, [], EN);
      expect(a.risk).toBe("navigate");
      expect(a.reason).not.toContain("has no button");
      expect(decide(off, normalizeAction({ do: "key", key: "Ctrl+F2" }), a).run).toBe(true);
      expect(assessAction({ do: "key", key: "Control+F2" }, view, [], EN).risk).toBe("navigate");
    }
  });
  test("a key carried by a tooltip that names it, or by a button behind \">>\", is that button", () => {
    const view = lines(
      "TRANSACTION ME2L  PROGRAM RM06EL00  SCREEN 1000",
      'WINDOW wnd[0]  "Purchasing Documents per Supplier"',
      "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
      "wnd[0]/tbar[1]/btn[34]  button  Save As Template  (Saves Current Selection as Template (Ctrl+F10))  (behind \">>\")",
    );
    const a = assessAction({ do: "key", key: "Ctrl+F10" }, view, [], EN);
    expect(a.risk).toBe("commit");
    expect(a.reason).toContain("Save As Template");
  });
});
