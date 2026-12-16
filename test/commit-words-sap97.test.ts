/**
 * SAP-97: Finalize, Commit, Sign, Transfer, Generate and Convert are commit words, in every commit-word language.
 * With writes off nothing changes for them (they were refused as "not known to be safe"); with writes on a batch now
 * stops after them whatever SAP shows (#164 goes on past a button only not known to be safe). Labels that only name
 * an object or a field keep their reading: "Display Transfer Order", "Stock Transfer", "+/- Sign", "Sign In". No SAP.
 */
import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../src/core/action.js";
import { decide, merelyUnknown, policyFromEnv } from "../src/core/guard.js";
import type { Assessment } from "../src/core/types.js";
import type { DiagScreen, DiagWindow } from "../src/diag/index.js";
import { commitWord, displayTitle, safeWord } from "../src/core/words.js";
import { assessAction as fioriAssess } from "../src/fiori/risk.js";
import { assess } from "../src/sapgui/assess.js";
import type { Control } from "../src/sapgui/facts.js";
import { assessDiag, resolveTarget } from "../src/sapgui-diag/index.js";
import { assessAction as webAssess } from "../src/webgui/assess.js";
import { screen } from "./sapgui/fixtures.js";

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
    expect(displayTitle("EN", "Transfer Stock: Display")).toBe(false);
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
