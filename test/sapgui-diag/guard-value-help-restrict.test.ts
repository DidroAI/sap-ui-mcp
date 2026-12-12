/**
 * Field test of 2026-12-12 (F1), on the DIAG method: a value help's "Restrict Value Range" popup lists the search
 * help's fields ("Deletion flag") with a "Multiple selection" button each, and its field names were read as a question,
 * so Continue (Enter) was refused with SAP_WRITE=off. The popup is recognised by the value help's program (SAPLSDH4) or
 * its "Maximum No. of Hits" field; the same layout under another program is still read. Synthetic screens.
 */
import { describe, expect, test } from "bun:test";
import { decide, policyFromEnv } from "../../src/core/guard.js";
import type { Action } from "../../src/core/types.js";
import type { DiagElement, DiagKey, DiagScreen, DiagWindow } from "../../src/diag/index.js";
import { assessDiag, resolveTarget } from "../../src/sapgui-diag/index.js";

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

describe("DIAG: a value help's Restrict Value Range popup", () => {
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
