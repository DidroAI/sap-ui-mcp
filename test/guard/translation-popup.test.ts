import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../../src/core/action.js";
import { decide, policyFromEnv } from "../../src/core/guard.js";
import type { Action, Assessment } from "../../src/core/types.js";
import { assess } from "../../src/sapgui/assess.js";
import type { Control, Screen } from "../../src/sapgui/facts.js";
import { resolve } from "../../src/sapgui/resolve.js";
import { assessAction } from "../../src/webgui/assess.js";

// SE91 > Goto > Translation (GitHub #138): the Workbench's popup "Target language for translation" (fields RSETX-*)
// opens the translation editor with "Translate (Enter)", and the editor is a classic list whose target line is an
// input field (txt[0,4]). With SAP_WRITE=off the editor opens and its field takes input; Save stays a write.
// "Translate" is no safe word elsewhere: AW01N's "Translate currency amounts" and consolidation's currency
// translation are other functions. Synthetic screens only.

const off = policyFromEnv({ SAP_WRITE: "off" });
const lines = (...l: string[]) => l.join("\n");

const MESSAGES = lines(
  "TRANSACTION SE91  PROGRAM SAPLWBMESSAGES  SCREEN 101  SYSTEM XYZ (100) host",
  'WINDOW wnd[0]  "Display Messages"',
  "wnd[0]/tbar[0]/okcd  command-field",
  "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
  "wnd[0]/tbar[0]/btn[11]  button  Save (Ctrl+S)",
);
const popup = (enter = "Translate (Enter)", field = "wnd[1]/usr/ctxtRSETX-TARG_LANGU", title = "Target language for translation", below = MESSAGES) =>
  lines(
    below,
    `WINDOW wnd[1]  "${title}"`,
    'wnd[1]/usr/ctxtRSETX-MASTERLANG  field  Original language = "DE"  (edit)  (f4)',
    'wnd[1]/usr/txtRSETX-LANG_TEXT  field  Name of Language = "German"  (read-only)',
    `${field}  field  Target language = "FR"  (edit)  (f4)`,
    `wnd[1]/tbar[0]/btn[0]  button  ${enter}`,
    "wnd[1]/tbar[0]/btn[5]  button  Translate (F5)",
    "wnd[1]/tbar[0]/btn[12]  button  Cancel (F12)",
  );
/** SE63's editor: a classic list whose target line is an input field. */
const EDITOR = lines(
  "TRANSACTION SE91  PROGRAM SAPMSSY0  SCREEN 120  SYSTEM XYZ (100) host",
  'WINDOW wnd[0]  "MESS (BC) deDE -> frFR: ZZ 001"',
  "wnd[0]/tbar[0]/okcd  command-field",
  "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
  "wnd[0]/tbar[0]/btn[11]  button  Save (Ctrl+S)",
  "wnd[0]/tbar[0]/btn[0]  button  Refresh (Enter)",
  "wnd[0]/tbar[1]/btn[26]  button  Delete Target Text (Ctrl+F2)",
  "wnd[0]/tbar[1]/btn[20]  button  Copy Source Text (Shift+F8)",
  "wnd[0]/usr  list  all rows shown",
  "wnd[0]/usr/lbl[0,3]  label  Ein Beispieltext",
  'wnd[0]/usr/txt[0,4]  field   = "Un exemple"  (edit)',
);

const web = (action: Action, view: string, language = "EN"): Assessment => assessAction(normalizeAction(action), view, [], { language });
const runs = (action: Action, view: string): boolean => decide(off, normalizeAction(action), web(action, view)).run;
const enter = { do: "press", id: "wnd[1]/tbar[0]/btn[0]" } as const;

describe("Web GUI: SE91's Translate opens the editor with writes off", () => {
  test("Translate (Enter), by its button and by Enter, runs", () => {
    expect(runs(enter, popup())).toBe(true);
    expect(runs({ do: "key", key: 0 }, popup())).toBe(true);
    expect(runs({ do: "key", key: "Enter" }, popup())).toBe(true);
    expect(web(enter, popup()).reason).toContain("opens the translation editor");
    // German logon: "Übersetzen (Enter)".
    expect(decide(off, normalizeAction(enter), web(enter, popup("Übersetzen (Enter)"), "DE")).run).toBe(true);
  });
  test("the same words elsewhere are still refused", () => {
    // A popup without the Workbench's target language field: a currency translation, say.
    expect(runs(enter, popup("Translate (Enter)", "wnd[1]/usr/ctxtRWCUR-TARGET_CURR", "Translate currency amounts"))).toBe(false);
    // A button of the popup that is not Enter, though it says Translate.
    expect(runs({ do: "press", id: "wnd[1]/tbar[0]/btn[5]" }, popup())).toBe(false);
    // A button labelled "(Enter)" that is not Enter's (btn[5], a body button), and Enter labelled with another key.
    expect(runs({ do: "press", id: "wnd[1]/tbar[0]/btn[5]" }, popup().replace("Translate (F5)", "Translate (Enter)"))).toBe(false);
    expect(runs({ do: "press", id: "wnd[1]/usr/btnGO" }, lines(popup(), "wnd[1]/usr/btnGO  button  Translate (Enter)"))).toBe(false);
    expect(runs(enter, popup("Translate (F8)"))).toBe(false);
    // The field deeper in a subscreen of some other program: not the Workbench's popup.
    expect(runs(enter, popup("Translate (Enter)", "wnd[1]/usr/subS:ZPROG:0100/ctxtRSETX-TARG_LANGU"))).toBe(false);
    // Enter whose words say more than Translate.
    expect(runs(enter, popup("Translate and Save (Enter)"))).toBe(false);
    expect(runs(enter, popup("Translate and Release (Enter)"))).toBe(false);
    // The popup not on top: another popup over it.
    const covered = lines(popup(), 'WINDOW wnd[2]  "Information"', "wnd[2]/usr/txtMSG  label  Something", "wnd[2]/tbar[0]/btn[0]  button  Translate (Enter)");
    expect(runs(enter, covered)).toBe(false);
    // On the main window, "Translate (Enter)" is no Workbench popup.
    expect(runs({ do: "press", id: "wnd[0]/tbar[0]/btn[0]" }, lines(MESSAGES, "wnd[0]/usr/ctxtRSETX-TARG_LANGU  field  Target language = \"FR\"  (edit)", "wnd[0]/tbar[0]/btn[0]  button  Translate (Enter)"))).toBe(false);
  });
  test("in the editor: the list's input field takes set; Save and the editing functions stay writes, Enter as before", () => {
    expect(runs({ do: "set", id: "wnd[0]/usr/txt[0,4]", value: "Test" }, EDITOR)).toBe(true);
    expect(runs({ do: "set", id: "txt[0,4]", value: "Test" }, EDITOR)).toBe(true);
    expect(web({ do: "press", id: "wnd[0]/tbar[0]/btn[11]" }, EDITOR).risk).toBe("commit");
    expect(web({ do: "key", key: 11 }, EDITOR).risk).toBe("commit");
    expect(runs({ do: "press", id: "wnd[0]/tbar[1]/btn[26]" }, EDITOR)).toBe(false);
    expect(runs({ do: "press", id: "wnd[0]/tbar[1]/btn[20]" }, EDITOR)).toBe(false);
    expect(runs({ do: "key", key: 0 }, EDITOR)).toBe(true);
    expect(runs({ do: "press", id: "wnd[0]/tbar[0]/btn[3]" }, EDITOR)).toBe(true);
  });
});

// ---- SAP GUI for Windows: Enter there is decided by its key unless its words act (unchanged) ----------------

const btn = (id: string, tip: string): Control => ({ id, type: "GuiButton", name: id.slice(id.lastIndexOf("/") + 1), text: "", tip, changeable: true });
const field = (id: string, text: string): Control => ({ id, type: "GuiCTextField", name: id.slice(id.lastIndexOf("/") + 4), text, tip: "", changeable: true });
function sapPopup(enterTip: string): Screen {
  const main: Control[] = [{ id: "wnd[0]", type: "GuiMainWindow", name: "wnd[0]", text: "Display Messages", tip: "", changeable: false }, btn("wnd[0]/tbar[0]/btn[11]", "Save   (Ctrl+S)")];
  const pop: Control[] = [
    { id: "wnd[1]", type: "GuiModalWindow", name: "wnd[1]", text: "Target language for translation", tip: "", changeable: false },
    field("wnd[1]/usr/ctxtRSETX-TARG_LANGU", "FR"),
    btn("wnd[1]/tbar[0]/btn[0]", enterTip),
    btn("wnd[1]/tbar[0]/btn[12]", "Cancel   (F12)"),
  ];
  return {
    transaction: "SE91",
    program: "SAPLWBMESSAGES",
    screen: "0101",
    language: "EN",
    activeWindow: "wnd[1]",
    windows: [
      { id: "wnd[0]", title: "Display Messages", controls: main },
      { id: "wnd[1]", title: "Target language for translation", controls: pop },
    ],
  };
}
const gui = (s: Screen, action: Action): Assessment => {
  const a = normalizeAction(action);
  return assess(s, a, a.id ? resolve(s, a.id) : undefined);
};

describe("SAP GUI: the same popup", () => {
  test("Translate (Enter) navigates, by its button and by Enter; with words that save it is a write", () => {
    expect(gui(sapPopup("Translate   (Enter)"), { do: "press", id: "wnd[1]/tbar[0]/btn[0]" }).risk).toBe("navigate");
    expect(gui(sapPopup("Translate   (Enter)"), { do: "key", key: 0 }).risk).toBe("navigate");
    expect(gui(sapPopup("Translate and Save   (Enter)"), { do: "press", id: "wnd[1]/tbar[0]/btn[0]" }).risk).toBe("commit");
  });
});
