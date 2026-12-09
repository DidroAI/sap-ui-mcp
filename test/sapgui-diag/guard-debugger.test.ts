/**
 * The ABAP Debugger on the DIAG method: read, never driven, with writes on or off (as in Web GUI). The new debugger
 * (RSTPDAMAIN) and the classic one (SAPMSSY3) take Enter, F8 Continue, a value typed into a variable or a tab that
 * runs a script: each changes what the stopped step saves, and this method has no allow list for them.
 * Synthetic screens, no SAP GUI.
 */
import { describe, expect, test } from "bun:test";
import type { DiagKey } from "../../src/diag/index.js";
import { assessDiag } from "../../src/sapgui-diag/index.js";
import { fakeDriver, screen, sent, win } from "./fake-driver.js";

const key = (vkey: number, k: string, text: string): DiagKey => ({ vkey, key: k, text, tooltip: "", icon: "", enabled: true });
const KEYS = [key(0, "Enter", ""), key(5, "F5", "Single Step"), key(8, "F8", "Continue")];
const VAR = { kind: "field", name: "DYNP_VARS-WA_QUICK_VAR_LINE_1-VARVALUE", text: "100", row: 4, col: 10, width: 20, input: true, hidden: false, path: [], etype: 130 } as never;

const debuggerScreen = (program: string, title = "ABAP Debugger (1) (Exclusive)") => screen([win({ program, title, dynpro: "0100", keys: KEYS, elements: [VAR] })]);

describe("the ABAP Debugger on the DIAG method", () => {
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
