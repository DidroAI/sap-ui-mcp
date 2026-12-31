/**
 * What a DIAG task's answers carry and cost, pinned: the flows of the token
 * probe (flows.ts; bun scripts/dev/diag-tokens.ts prints their numbers) through
 * the real decoder, driver and MCP server. Every answer keeps its facts:
 * status bar messages, rows, the screen's identity, popups and refusals. A
 * whole view asked for (sap_look) is whole; an action's answer does not give
 * again what the agent was given on the visit to a screen (a table's columns,
 * the menu, keys and toolbar) while it stays the same, nor the NUMBERS
 * examples.
 */
import { beforeAll, describe, expect, test } from "bun:test";
import { passedMessages } from "../../../src/surfaces/diag/index.js";
import { FLOWS, type Measured, runFlow } from "./flows.js";
import { UNCHANGED } from "../../../src/mcp/look-tools.js";

const answers = new Map<string, Measured[]>();
beforeAll(async () => {
  for (const flow of FLOWS) answers.set(flow.name, (await runFlow(flow)).measured);
});
const answer = (flow: string, n: number) => answers.get(flow)?.[n - 1]?.answer ?? "";

describe("DIAG flows: every answer carries its facts", () => {
  for (const flow of FLOWS)
    test(`${flow.name}: ${flow.task}`, () => {
      expect(flow.facts.filter(([n, text]) => !answer(flow.name, n).includes(text))).toEqual([]);
    });
});

describe("DIAG flows: whole views whole; what an action's answer does not say again", () => {
  test("VA03: the look after the overview is the whole screen again: rows, status, window, columns, menu, keys, toolbar", () => {
    const overview = answer("va03-lookup", 3);
    const again = answer("va03-lookup", 5);
    expect(again.split("\n")[0]).toBe(UNCHANGED);
    for (const line of ["Item VBAP-POSNR | Material RV45A-MABNR", "keys  keys  Item (F2)", "tbar[0]  toolbar  Save {btn[11]} (F11), Back {btn[3]} (F3), Exit {btn[15]} (Shift+F3)", "btn[5]  button  Display document flow (F5)", "mbar  menubar  Sales document, Edit, Goto", 'WINDOW wnd[0]  "Display Standard Order 4711: Overview"', "sbar  status  S: Consider the subsequent documents  (V1 081)", "  row 1 r19: Item=20; Material=WIDGET-B; Order Quantity=12"]) {
      expect(overview).toContain(line);
      expect(again).toContain(line);
    }
    expect(again).not.toContain("as listed before");
  });
  test("FB50: the second batch is answered with the changes, the table's columns as before", () => {
    const second = answer("fb50-entry", 3);
    expect(second).toStartWith("Ran 5 actions.");
    expect(second).toContain("CHANGED 6 of 32 lines on FB50");
    expect(second).toContain('~ tblSAPLFSKBTABLE  table  rows 14 (2 with data on show) "2 Items ( No entry variant selected )", 9 columns as before');
    expect(second).toContain("row 1 r14: G/L acct=[113100]; Short Text=Sample Bank (domestic)");
    expect(second).not.toContain("G/L acct ACGL_ITEM-HKONT |");
    expect(second).not.toContain("keys  keys");
  });
  test("FB50: the popup's own keys are given; the screen below is shortened as on the other surfaces", () => {
    const popup = answer("fb50-entry", 5);
    // Its values (the read-only ones up to 5) say where the popup came from; the rest is counted.
    expect(popup).toContain('txtACGL_HEAD-BKTXT  field  Doc.Header Text = "ZTEST-0001"  (edit)');
    // The table's line behind the popup, as on the other surfaces (a table's own line is kept); its rows are counted.
    expect(popup).toContain('txtACGL_HEAD-BUKRS  field  Company Code = "1000"  (read-only)\ntblSAPLFSKBTABLE  table  rows 14 (2 with data on show) "2 Items ( No entry variant selected )", 9 columns: as listed before\n  (20 more lines behind the popup: buttons, menus, read-only and empty fields, list rows; sap_look full=true shows them)\nWINDOW wnd[1]  "Exit Editing"');
    expect(popup).not.toContain("mbar");
    expect(popup).toContain("btn[0]  button  Continue (Enter)\nbtn[12]  button  Cancel (F12)");
  });
  test("NUMBERS: whole in a session's first answer that shows an amount, then in brief", () => {
    const numbers = (flow: string) => (answers.get(flow) ?? []).map((m) => m.answer.split("\n").find((l) => l.startsWith("NUMBERS ")));
    expect(numbers("va03-lookup")).toEqual([
      undefined,
      undefined,
      'NUMBERS 1.234,56  (decimal comma: "1.000" is one thousand, "1,000" is one, "312,000" is 312; as seen on an earlier screen; dates DD.MM.YYYY)',
      "NUMBERS 1.234,56  (decimal comma; dates DD.MM.YYYY)",
      "NUMBERS 1.234,56  (decimal comma; dates DD.MM.YYYY)",
    ]);
    const fb50 = numbers("fb50-entry");
    expect(fb50[0]).toStartWith('NUMBERS 1.234,56  (decimal comma: "1.000" is one thousand');
    // The popup (5th answer) shows the document's amounts behind it, as the other surfaces do.
    expect(fb50.slice(1)).toEqual(["NUMBERS 1.234,56  (decimal comma; dates DD.MM.YYYY)", "NUMBERS 1.234,56  (decimal comma; dates DD.MM.YYYY)", undefined, "NUMBERS 1.234,56  (decimal comma; dates DD.MM.YYYY)", undefined]);
  });
});

describe("DIAG flows: what the agent entered is its own", () => {
  test("no answer marks a field \"(set by SAP)\": every value that changed was entered by the flow, or is read-only", () => {
    expect([...answers.values()].flat().filter((m) => m.answer.includes("(set by SAP)")).map((m) => m.answer)).toEqual([]);
  });
});

describe("DIAG flows: what the answers cost", () => {
  test("no more than measured (characters of every answer of every flow)", () => {
    // 23,597 when last measured, on the synthetic screens of test/surfaces/diag/decoder/scenarios.ts: the compact view in the grammar of
    // the other surfaces, one control per line with its scripting id and state, and the standard toolbar (22,478 with
    // DIAG's row lines). A change that adds to the answers raises it: run bun scripts/dev/diag-tokens.ts --show to see
    // where, and raise the bound only when the text is worth its tokens.
    const total = [...answers.values()].flat().reduce((sum, m) => sum + m.answer.length, 0);
    expect(total).toBeLessThan(24_500);
  });
});

/**
 * A step whose answer goes through more than one screen keeps the messages of the screens before the
 * last: FB50's Save (2026-11-25) answered "S: Document 100000006 was posted in company code 1000", and SAP
 * GUI went on at once to the empty entry screen, "E: Enter valid date". The agent saw only the error,
 * thought nothing was posted, and posted the document again.
 */
const kept = [
  { step: 7, line: "sbar  status  W: G/L account 476000 is relevant to tax; check code  (FS 219)" },
  { step: 9, line: "sbar  status  S: Document 100000006 was posted in company code 1000  (F5 312)" },
  { step: 10, line: "sbar  status  E: Enter valid date  (F5 114)" },
];

describe("messages of the screens a step went through", () => {
  test("those after the step began and before its last screen, once each", () => {
    expect(passedMessages(kept, 8, "sbar  status  E: Enter valid date  (F5 114)")).toEqual(["SAP also showed, on a screen this step went through: S: Document 100000006 was posted in company code 1000  (F5 312)"]);
  });
  test("nothing when the step had one screen", () => {
    expect(passedMessages(kept, 9, "sbar  status  E: Enter valid date  (F5 114)")).toEqual([]);
    expect(passedMessages([], 0, undefined)).toEqual([]);
  });
});

describe("the success message of the screen an action ended on", () => {
  test("is said in the action's line; an error or warning is not (the batch stops on those), nor an unmoved step", async () => {
    const { successNote } = await import("../../../src/surfaces/diag/index.js");
    const at = (type: string, text: string) => ({ mode: 0, step: 1, session: {}, windows: [], message: { type, text, id: "F5", number: "312" } }) as never;
    expect(successNote(true, at("S", "Document 100000012 was posted in company code 1000"))).toBe("SAP: S: Document 100000012 was posted in company code 1000  (F5 312)");
    expect(successNote(true, at("E", "Enter valid date"))).toBeUndefined();
    expect(successNote(false, at("S", "x"))).toBeUndefined();
  });
});
