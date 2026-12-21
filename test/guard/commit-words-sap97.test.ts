/**
 * SAP-97: Finalize, Commit, Sign, Transfer, Generate and Convert are commit words, in every commit-word language.
 * With writes off nothing changes for them (they were refused as "not known to be safe"); with writes on a batch now
 * stops after them whatever SAP shows (#164 goes on past a button only not known to be safe). Labels that only name
 * an object or a field keep their reading: "Display Transfer Order", "Stock Transfer", "+/- Sign", "Sign In". No SAP.
 */
import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../../src/core/action.js";
import { decide, merelyUnknown, policyFromEnv } from "../../src/core/guard.js";
import type { Assessment } from "../../src/core/types.js";
import type { DiagScreen, DiagWindow } from "../../src/diag/index.js";
import { commitWord, displayTitle, draftEdit, safeWord } from "../../src/core/words.js";
import { assessAction as fioriAssess } from "../../src/fiori/risk.js";
import type { ControlFacts } from "../../src/fiori/ui5.js";
import { assess } from "../../src/sapgui/assess.js";
import type { Control } from "../../src/sapgui/facts.js";
import { assessDiag, resolveTarget } from "../../src/sapgui-diag/index.js";
import { assessAction as webAssess } from "../../src/webgui/assess.js";
import { screen } from "../sapgui/fixtures.js";

const WEB = ["TRANSACTION ZT02  PROGRAM ZPROG  SCREEN 200  SYSTEM XYZ (100) host", 'WINDOW wnd[0]  "Change Order"', "wnd[0]/tbar[0]/okcd  command-field"];
const diag = (text: string): DiagScreen =>
  ({
    mode: 0,
    step: 1,
    session: { language: "E", tcode: "VA02" },
    windows: [
      {
        index: 0, modal: false, title: "Change Sales Order", program: "SAPMV45A", dynpro: "4001", guiStatus: "", guiStatusProgram: "", size: { rows: 17, cols: 124 }, menus: [], toolbar: [], keys: [], tabstrips: [], tables: [], controls: [], containers: [],
        elements: [{ kind: "button", name: "BT_X", text, fcode: "ZX", row: 1, col: 1, width: 20, input: true, hidden: false, path: [], etype: 115 }],
      } as unknown as DiagWindow,
    ],
  }) as DiagScreen;

/** A button with this text, as SAP GUI (COM), Web GUI, DIAG and Fiori rate it. */
function ratings(text: string): [string, Assessment][] {
  const press = normalizeAction({ do: "press", id: "wnd[0]/usr/btnX" });
  const target: Control = { id: "wnd[0]/usr/btnX", type: "GuiButton", name: "btnX", text, tip: "", changeable: true };
  const d = diag(text);
  const dpress = normalizeAction({ do: "press", id: "{ZX}" });
  return [
    ["com", assess(screen("va03"), press, target)],
    ["web", webAssess(press, [...WEB, `wnd[0]/usr/btnX  button  ${text}`].join("\n"), [], { language: "EN" })],
    ["diag", assessDiag(d, dpress, resolveTarget(d, dpress))],
    ["fiori", fioriAssess(normalizeAction({ do: "press", id: "x" }), { type: "sap.m.Button", id: "app--x", text }, { language: "en-US" })],
  ];
}

const button = (text: string, more: Partial<ControlFacts> = {}): ControlFacts => ({ type: "sap.m.Button", id: "app--ok", text, buttonType: "Default", ...more });
const off = policyFromEnv({ SAP_WRITE: "off" });
const press = normalizeAction({ do: "press", id: "wnd[0]/usr/btnX" });

describe("SAP-97: the new commit words", () => {
  test("in every commit-word language", () => {
    const cases: [string, string][] = [
      ["Finalize", "finalize or commit"],
      ["Finalise", "finalize or commit"],
      ["Finalisieren", "finalize or commit"],
      ["Fertigstellen", "finalize or commit"],
      ["Finaliser", "finalize or commit"],
      ["Finalizzare", "finalize or commit"],
      ["Finaliseren", "finalize or commit"],
      ["Commit", "finalize or commit"],
      ["Commit Work", "finalize or commit"],
      ["Festschreiben", "finalize or commit"],
      ["Sign", "sign"],
      ["Sign Document", "sign"],
      ["Signieren", "sign"],
      ["Unterschreiben", "sign"],
      ["Signer", "sign"],
      ["Firmar", "sign"],
      ["Assinar", "sign"],
      ["Firmare", "sign"],
      ["Ondertekenen", "sign"],
      ["Transfer", "transfer"],
      ["Transfer Stock", "transfer"],
      ["Übertragen", "transfer"],
      ["Umbuchen", "transfer"],
      ["Transférer", "transfer"],
      ["Transferir", "transfer"],
      ["Trasferire", "transfer"],
      ["Overboeken", "transfer"],
      ["Generate", "generate or convert"],
      ["Generate Invoice", "generate or convert"],
      ["Generieren", "generate or convert"],
      ["Générer", "generate or convert"],
      ["Generar", "generate or convert"],
      ["Gerar", "generate or convert"],
      ["Generare", "generate or convert"],
      ["Genereren", "generate or convert"],
      ["Convert", "generate or convert"],
      ["Konvertieren", "generate or convert"],
      ["Convertir", "generate or convert"],
      ["Converter", "generate or convert"],
      ["Convertire", "generate or convert"],
      ["Converteren", "generate or convert"],
      // Camel case, as a Fiori handler or a function name shows it.
      ["onFinalizeDocument", "finalize or commit"],
      ["GenerateReport", "generate or convert"],
    ];
    for (const [text, means] of cases) expect([text, commitWord(text)]).toEqual([text, means]);
  });

  test("labels that only name an object or a field are no commit", () => {
    for (const text of [
      "Display Transfer Order 1234",
      "Transfer Order",
      "Transfer Orders for Material",
      "Transfer Requirement",
      "Stock Transfer",
      "Stock Transfer Overview",
      "Purchase Order",
      "+/- Sign",
      "Plus/Minus Sign",
      "Debit/Credit Sign",
      "Sign Indicator",
      "Sign In",
      "Generation Date",
      "Conversion Factor",
      "Commitment Item",
      "Signature",
      "Final",
    ])
      expect([text, commitWord(text)]).toEqual([text, undefined]);
    // An object noun does not excuse another commit word in the same text.
    expect(commitWord("Create Transfer Order")).toBe("create");
    expect(commitWord("Stock Transfer Posting")).toBe("post");
    // A display title that names a transfer order still says the screen only displays.
    expect(displayTitle("EN", "Display Transfer Order 1234: Overview")).toBe(true);
  });

  test("Spanish Finalizar stays the exit it is on a popup; Finalizar la sesión still logs off", () => {
    expect(commitWord("Finalizar")).toBeUndefined();
    expect(safeWord("ES", "Finalizar")).toBe("exit");
    expect(commitWord("Finalizar la sesión")).toBe("log off");
  });

  test("every surface: a named write (it stops a batch with writes on), refused with writes off; Back next to it still runs", () => {
    for (const text of ["Finalize", "Commit", "Sign", "Transfer", "Generate", "Convert", "Signieren", "Übertragen"])
      for (const [surface, r] of ratings(text)) {
        expect([text, surface, r.risk, merelyUnknown(r)]).toEqual([text, surface, "commit", false]);
        expect([text, surface, decide(off, press, r).run]).toEqual([text, surface, false]);
      }
    for (const text of ["Back", "Display"])
      for (const [surface, r] of ratings(text)) expect([text, surface, r.risk, decide(off, press, r).run]).toEqual([text, surface, "navigate", true]);
  });
});

/**
 * Review of #212: the new words are read on what a control is labelled, not as nouns in what a screen says. A message
 * popup that names a transfer or a sign is still only a message (its Enter acknowledges it), a display title that
 * names one still displays; a question that asks for one, a button that does one and a line edit beside one stay writes.
 */
describe("SAP-97: the new words in titles and messages", () => {
  const MESSAGES: [string, string][] = [
    ["Error", "Sign must be + or -"],
    ["Information", "Transfer not possible: bin 01 is locked"],
    ["Error", "Generate the program first"],
    ["Information", "Convert the document before you continue"],
    ["Error", "Commit work failed"],
    ["Information", "Data transfer completed"],
    ["Transfer Data", "Specify a plant"],
  ];
  const ctl = (id: string, type: string, text: string, more: Partial<Control> = {}): Control => ({ id, type, name: id.split("/").pop() ?? id, text, tip: "", ...more });
  const comPopup = (title: string, line: string, body: Control[] = []) => ({
    transaction: "VA02",
    program: "SAPMV45A",
    screen: "4001",
    language: "EN",
    activeWindow: "wnd[1]",
    windows: [
      { id: "wnd[0]", title: "Change Sales Order", controls: [ctl("wnd[0]", "GuiMainWindow", "")] },
      {
        id: "wnd[1]",
        title,
        controls: [
          ctl("wnd[1]", "GuiModalWindow", title),
          ctl("wnd[1]/usr/txtMESSTXT1", "GuiTextField", line, { changeable: false }),
          ...body,
          ctl("wnd[1]/tbar[0]/btn[0]", "GuiButton", "", { tip: "Confirm   (Enter)" }),
        ],
      },
    ],
  });
  const webPopup = (title: string, line: string, body: string[] = []) =>
    [...WEB, `WINDOW wnd[1]  "${title}"`, `wnd[1]/usr/txtMESSTXT1  label  ${line}`, ...body, "wnd[1]/tbar[0]/btn[0]  button  Confirm (Enter)"].join("\n");
  const diagPopup = (title: string, line: string): DiagScreen => {
    const s = diag("Back");
    const popup = {
      ...s.windows[0],
      index: 1,
      modal: true,
      title,
      program: "SAPMSDYP",
      dynpro: "0010",
      toolbar: [{ vkey: 0, key: "Enter", text: "Confirm", tooltip: "", icon: "", enabled: true }],
      keys: [{ vkey: 12, key: "F12", text: "Cancel", tooltip: "", icon: "", enabled: true }],
      elements: [{ kind: "field", name: "MESSTXT1", text: line, row: 0, col: 5, width: 50, input: false, hidden: false, path: [], etype: 130 }],
    } as unknown as DiagWindow;
    return { ...s, windows: [s.windows[0] as DiagWindow, popup] } as DiagScreen;
  };
  const enter = normalizeAction({ do: "press", id: "wnd[1]/tbar[0]/btn[0]" });
  const key0 = normalizeAction({ do: "key", key: 0 });

  test("Confirm on a message popup that names one acknowledges the message, on SAP GUI, Web GUI and DIAG", () => {
    for (const [title, line] of MESSAGES) {
      const com = comPopup(title, line);
      const target = com.windows[1]?.controls.find((c) => c.id === "wnd[1]/tbar[0]/btn[0]");
      const rated: [string, Assessment][] = [
        ["com", assess(com, enter, target)],
        ["web", webAssess(enter, webPopup(title, line), [], { language: "EN" })],
        ["diag", assessDiag(diagPopup(title, line), key0)],
      ];
      for (const [surface, r] of rated) expect([line, surface, r.reason.includes("acknowledges the message"), decide(off, enter, r).run]).toEqual([line, surface, true, true]);
    }
  });

  test("a popup that asks for one is still a write: its question, and a Yes in its body", () => {
    for (const line of ["Transfer the stock?", "Do you want to sign the document?"]) {
      const com = comPopup("Question", line);
      const target = com.windows[1]?.controls.find((c) => c.id === "wnd[1]/tbar[0]/btn[0]");
      expect([line, decide(off, enter, assess(com, enter, target)).run]).toEqual([line, false]);
      expect([line, decide(off, enter, webAssess(enter, webPopup("Question", line), [], { language: "EN" })).run]).toEqual([line, false]);
      expect([line, decide(off, key0, assessDiag(diagPopup("Question", line), key0)).run]).toEqual([line, false]);
      const yes = normalizeAction({ do: "press", id: "wnd[1]/usr/btnSPOP-OPTION1" });
      const withYes = comPopup("Transfer Stock", line, [ctl("wnd[1]/usr/btnSPOP-OPTION1", "GuiButton", "Yes")]);
      expect([line, decide(off, yes, assess(withYes, yes, withYes.windows[1]?.controls.find((c) => c.id === "wnd[1]/usr/btnSPOP-OPTION1"))).run]).toEqual([line, false]);
    }
  });

  test("a display title that names one still displays; a button that does one there is still refused", () => {
    for (const title of ["Display Data Transfer", "Display Bank Transfer 100", "Display Archive Files: Generate", "Display Sign Logic", "Display Commit Log", 'Display View "Data Transfer Settings": Details'])
      expect([title, displayTitle("EN", title)]).toEqual([title, true]);
    const view = (title: string, button: string) => ["TRANSACTION SM30  PROGRAM SAPLSVIM  SCREEN 0101  SYSTEM XYZ (100) host", `WINDOW wnd[0]  "${title}"`, "wnd[0]/tbar[0]/okcd  command-field", "wnd[0]/tbar[0]/btn[3]  button  Back (F3)", `wnd[0]/usr/btnX  button  ${button}`].join("\n");
    for (const title of ['Display View "Data Transfer Settings": Details', "Display Bank Transfer 100", "Display Standard Order 100"]) {
      const partner = webAssess(press, view(title, "Partner"), [], { language: "EN" });
      expect([title, partner.reason, decide(off, press, partner).run]).toEqual([title, 'button "Partner" on a screen that only displays', true]);
      for (const write of ["Transfer", "Generate", "Sign"]) expect([title, write, decide(off, press, webAssess(press, view(title, write), [], { language: "EN" })).run]).toEqual([title, write, false]);
    }
  });

  test("on an unsaved new document, a line edit beside one of them is that write", () => {
    for (const t of ["Delete and Sign", "Create and Finalize", "Delete and Commit", "Delete and Transfer", "Lock and Generate"]) expect([t, draftEdit(t)]).toEqual([t, false]);
    for (const t of ["Delete", "Create item", "Delete item"]) expect([t, draftEdit(t)]).toEqual([t, true]);
  });

  test("Fiori: OK of an error that names one is refused with the way out", () => {
    const ok = button("OK", { dialog: { type: "sap.m.MessageBox", title: "Error", text: "Transfer failed: plant 1010 is blocked" } });
    const r = fioriAssess(normalizeAction({ do: "press", id: "x" }), ok, { language: "en-US" });
    expect([r.risk, r.reason.includes("press its Cancel or Close, or key Escape")]).toEqual(["commit", true]);
  });
});
