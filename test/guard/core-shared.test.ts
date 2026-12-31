/**
 * The guard's shared pieces (src/guard/assess-helpers.ts, src/core/vkeys.ts, guard/safe-text.ts viewCloser and
 * actsIn): one copy for every surface, and the differences a surface keeps on purpose, named as parameters. Also the
 * copies that were wrong before they were shared: a VBScript export that dropped keys SAP GUI had sent, and a key
 * name ("constructor") that SAP GUI read as a key.
 */
import { describe, expect, test } from "bun:test";
import { normalizeAction, normalizeKey } from "../../src/guard/action.js";
import { ActionError } from "../../src/core/types.js";
import { buttonKey, closes, ending, sapName, VALUE_TEXT, yesText } from "../../src/guard/assess-helpers.js";
import { actsIn, exitWord, safeText, viewCloser, withoutExits } from "../../src/guard/safe-text.js";
import { functionKeyName, functionKeyNumber, vkeyName } from "../../src/core/vkeys.js";
import { keyName as diagKeyName } from "../../src/core/diag-text.js";
import { exportTest } from "../../src/record/export/index.js";
import { vkeyNumber as vbsVkey } from "../../src/record/export/vbs.js";
import { keyName as testerKeyName } from "../../src/record/export/words.js";
import { keyName as codeKeyName } from "../../src/record/export/sap-ts-tidy.js";
import { FORMAT, parseTest } from "../../src/view/format.js";
import { assess } from "../../src/surfaces/sapgui/assess.js";
import { TYPED_VKEYS, vkeyNumber as sapguiVkey } from "../../src/core/sapgui-keys.js";
import { vkey as webKey, vkeyNumber as webVkey } from "../../src/surfaces/webgui/keys.js";
import { screen } from "../surfaces/sapgui/fixtures.js";
import { closesView as fioriClosesView } from "../../src/guard/closes-view.js";

describe("one virtual key table (core/vkeys.ts)", () => {
  test("names: Enter, the 48 function keys, the keys SAP numbers from 70", () => {
    expect([0, 1, 12, 13, 15, 25, 40, 48].map(vkeyName)).toEqual(["Enter", "F1", "F12", "Shift+F1", "Shift+F3", "Ctrl+F1", "Ctrl+Shift+F4", "Ctrl+Shift+F12"]);
    expect([70, 80, 82, 84, 86].map(vkeyName)).toEqual(["Ctrl+E", "Ctrl+PageUp", "PageDown", "Ctrl+G", "Ctrl+P"]);
    expect([-1, 49, 69, 87, 99, 1.5].map(vkeyName)).toEqual([undefined, undefined, undefined, undefined, undefined, undefined]);
    for (let n = 1; n <= 48; n++) expect(functionKeyNumber(functionKeyName(n)!)).toBe(n);
  });

  test("every key SAP GUI sends reads back as itself, by SAP's name and by the surface's", () => {
    for (const n of TYPED_VKEYS) {
      expect(sapguiVkey(vkeyName(n))).toBe(n);
      expect(diagKeyName(n)).toBe(vkeyName(n)!);
    }
    expect(diagKeyName(94)).toBe("VKey 94");
  });

  test("Web GUI sends the same keys but Ctrl+G and Ctrl+P, which the browser keeps", () => {
    for (const n of TYPED_VKEYS) {
      if (n === 84 || n === 86) {
        expect(() => webKey(n)).toThrow("unknown virtual key");
        continue;
      }
      expect(webVkey(webKey(n))).toBe(n);
    }
    expect([webKey(11), webKey(12), webKey(40), webKey(70), webKey(80)]).toEqual(["Control+s", "Escape", "Control+Shift+F4", "Control+e", "Control+PageUp"]);
  });

  test("the exports name each key from the same table, each in its own words", () => {
    expect([0, 8, 15, 40, 99].map(testerKeyName)).toEqual(["Enter", "F8 (Execute)", "Shift+F3 (Exit)", "Ctrl+Shift+F4", "key 99"]);
    expect([0, 3, 26, 40, 82, 99].map(codeKeyName)).toEqual(["Enter", "Back", "Control+F2", "Control+Shift+F4", 82, 99]);
  });

  test("fix: a key that is not a whole number is no key, also to Web GUI (it pressed \"F1.5\")", () => {
    expect(() => webKey(1.5)).toThrow("unknown virtual key 1.5");
    expect(functionKeyName(1.5)).toBeUndefined();
  });

  test("fix: a key name that is an object's property is no key, and the agent is told which keys there are", () => {
    expect(sapguiVkey("constructor")).toBeUndefined();
    expect(sapguiVkey("__proto__")).toBeUndefined();
    for (const key of ["constructor", "__proto__", "constructor+F8", "toString", "hasOwnProperty+Enter"]) {
      expect(normalizeKey(key)).toBeUndefined();
      expect(() => normalizeAction({ do: "key", key })).toThrow(ActionError);
      expect(() => normalizeAction({ do: "key", key })).toThrow('key needs "key"');
    }
    // Before normalizeAction, SAP GUI's assess says it is no key: nothing can be sent, so nothing runs.
    expect(() => assess(screen("va03"), { do: "key", key: "constructor" })).toThrow("constructor is not a key of SAP GUI, so nothing was sent.");
  });

  test("fix: the VBScript export sends every key SAP GUI took, spelled as it was recorded", () => {
    expect(["PageDown", "Control+f", "ctrl+e", "escape", "enter", "f8", "8", "Shift+F3", "Control+s", "Tab"].map(vbsVkey)).toEqual([82, 71, 70, 12, 0, 8, 8, 15, 11, undefined]);
    const t = parseTest(
      JSON.stringify({
        format: FORMAT,
        name: "keys",
        recorded: { at: "2026-12-11T00:00:00Z", surface: "sapgui" },
        start: { transaction: "VA03" },
        variables: {},
        steps: [{ action: { do: "key", key: "PageDown" } }, { action: { do: "key", key: "Control+f" } }],
      }),
    );
    const v = exportTest(t, "vbs").text;
    expect(v).toContain("sendVKey 82");
    expect(v).toContain("sendVKey 71");
    expect(v).not.toContain("TODO: the key");
  });
});

describe("shared assess helpers (guard/assess-helpers.ts)", () => {
  test("a toolbar button's key and a control's SAP name, from its id", () => {
    expect(buttonKey("wnd[0]/tbar[1]/btn[8]")).toBe(8);
    expect(buttonKey("wnd[0]/usr/btnBT_PEIN")).toBeUndefined();
    expect(sapName("wnd[0]/usr/btnBT_PEIN")).toBe("BT_PEIN");
    expect(sapName("wnd[0]/usr/tblX/txtVBAP-POSNR[0,3]")).toBe("VBAP-POSNR");
  });

  test("ending: logging off alone closes; logging off and writing at once is refused", () => {
    expect(ending('button "Log Off"', undefined)).toEqual(closes('button "Log Off"'));
    expect(() => ending('button "Save and Log Off"', "save")).toThrow("would save and log off at once");
  });

  test("Yes: the word table's languages, and Fiori's Portuguese and Italian on top", () => {
    const wda = yesText();
    const fiori = yesText(["sim", "sì"]);
    for (const w of ["Yes", "ja", "Oui", "sí", "si"]) expect([wda.test(w), fiori.test(w)]).toEqual([true, true]);
    for (const w of ["Sim", "sì"]) expect([wda.test(w), fiori.test(w)]).toEqual([false, true]);
    expect(fiori.test("Yes, save")).toBe(false);
  });

  test("a value is a number or a key, not a word", () => {
    expect(["4711000050", "4500001234/10"].every((t) => VALUE_TEXT.test(t))).toBe(true);
    expect(["+1", "Acme Corp", "10 Items"].some((t) => VALUE_TEXT.test(t))).toBe(false);
  });
});

describe("what each surface keeps of its own, as a parameter", () => {
  test("Close: SAP GUI's view parts and Fiori's (Web Dynpro's too) differ on purpose", () => {
    // A log, a list or a program is a part of SAP GUI's screen; a header or an area one of a Fiori page.
    expect(safeText("EN", "Close Log")).toBe(true);
    expect(fioriClosesView("Close Log")).toBe(false);
    expect(fioriClosesView("Close Header Area")).toBe(true);
    expect(typeof safeText("EN", "Close Header Area")).toBe("string");
    // Both: an object beside Close closes the object; a key at the end is taken off where the surface still has it.
    expect(fioriClosesView("Close Posting Period")).toBe(false);
    expect(fioriClosesView("Close Dialog (Esc)")).toBe(true);
    const closer = viewCloser(["dialog"], []);
    expect([closer("Close"), closer("Close dialog"), closer("Close dialog (Esc)"), closer("Schließen")]).toEqual([true, true, false, true]);
  });

  test("exit words, read once for every surface", () => {
    expect(exitWord("Fenster schließen")).toBe("schließen");
    expect(exitWord("Display")).toBeUndefined();
    expect(withoutExits("Close Order").trim()).toBe("Order");
  });

  test("act words: Web GUI weighs one that only names a shown record, the other surfaces do not", () => {
    expect(actsIn("Display Output Log")).toBeUndefined();
    expect(actsIn("Display Output Log", false)).toBe("output");
    // A preview's own words aside on both; an act word beside it counts on both.
    expect([actsIn("Print Preview"), actsIn("Print Preview", false)]).toEqual([undefined, undefined]);
    expect(actsIn("Preview and Print", false)).toBe("print");
  });
});
