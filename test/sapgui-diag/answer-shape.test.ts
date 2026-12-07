/**
 * What a DIAG task's answers carry and cost, pinned: the flows of the token
 * probe (flows.ts; bun test/dev/diag-tokens.ts prints their numbers) through
 * the real decoder, driver and MCP server. Every answer keeps its facts:
 * status bar messages, rows, the screen's identity, popups and refusals. A
 * whole view asked for (sap_look) is whole; an action's answer does not give
 * again what the agent was given on the visit to a screen (a table's columns,
 * the menu, keys and toolbar) while it stays the same, nor the NUMBERS
 * examples.
 */
import { beforeAll, describe, expect, test } from "bun:test";
import { UNCHANGED } from "../../src/server.js";
import { FLOWS, type Measured, runFlow } from "./flows.js";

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
    for (const line of ["Item VBAP-POSNR | Material RV45A-MABNR", "keys: Item (F2) | Back (F3)", "toolbar: Display document flow (F5)", 'menu: Sales document | Edit | Goto', 'WINDOW 0  "Display Standard Order 4711: Overview"  area 26x185', "sbar  status  S: Consider the subsequent documents  (V1 081)", "  row 1 r19: Item=20; Material=WIDGET-B; Order Quantity=12"]) {
      expect(overview).toContain(line);
      expect(again).toContain(line);
    }
    expect(again).not.toContain("as listed before");
  });
  test("FB50: the second batch is answered with the changes, the table's columns as before", () => {
    const second = answer("fb50-entry", 3);
    expect(second).toStartWith("Ran 5 actions.");
    expect(second).toContain("CHANGED 6 of 18 lines on FB50");
    expect(second).toContain('~ r11  table TABLE "2 Items ( No entry variant selected )"  14 rows (2 with data on show), 9 columns as before');
    expect(second).toContain("row 1 r14: G/L acct=[113100]; Short Text=Sample Bank (domestic)");
    expect(second).not.toContain("G/L acct ACGL_ITEM-HKONT |");
    expect(second).not.toContain("keys:");
  });
  test("FB50: the popup's own keys are given; the screen below is only named, blocked", () => {
    const popup = answer("fb50-entry", 5);
    expect(popup).toContain('WINDOW 0  "Enter G/L Account Document: Company Code 1000"  area 26x185\n(blocked by the popup: 13 lines not shown; sap_look full=true shows them)\nWINDOW 1 popup');
    expect(popup).not.toContain("menu:");
    expect(popup).toContain("keys: Continue (Enter) | Cancel (F12)");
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
        // The popup (5th answer) shows no amount: the document behind it is blocked, not printed.
    expect(fb50.slice(1)).toEqual(["NUMBERS 1.234,56  (decimal comma)", "NUMBERS 1.234,56  (decimal comma)", undefined, undefined, undefined]);
  });
});

describe("DIAG flows: what the answers cost", () => {
  test("no more than measured (characters of every answer of every flow)", () => {
    // 22,478 when last measured (22,872 before the okcd and f4 marks, the blocked window and folded keys), on the synthetic screens of test/diag/scenarios.ts. A change that adds to the answers
    // raises it: run bun test/dev/diag-tokens.ts --show to see where, and raise the bound only when the text is worth its tokens.
    const total = [...answers.values()].flat().reduce((sum, m) => sum + m.answer.length, 0);
    expect(total).toBeLessThan(23_500);
  });
});
