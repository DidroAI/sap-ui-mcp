/**
 * What a DIAG task's answers carry and cost, pinned: the flows of the token
 * probe (flows.ts; bun test/dev/diag-tokens.ts prints their numbers) through
 * the real decoder, driver and MCP server. Every answer keeps its facts:
 * status bar messages, rows, the screen's identity, popups and refusals. What
 * the agent was given on a visit to a screen (a table's columns, the menu,
 * keys and toolbar, the NUMBERS examples) is not given again while it stays
 * the same.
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

describe("DIAG flows: what was said on a visit to a screen is not said again", () => {
  test("VA03: the look after the overview has its rows, status and window, its columns, menu, keys and toolbar as listed before", () => {
    const overview = answer("va03-lookup", 3);
    expect(overview).toContain("Item VBAP-POSNR | Material RV45A-MABNR");
    expect(overview).toContain("keys: Item (F2) | Back (F3)");
    const again = answer("va03-lookup", 5);
    expect(again.split("\n")[0]).toBe(UNCHANGED);
    for (const line of ["menu: as listed before", "keys: as listed before", "toolbar: as listed before", 'WINDOW 0  "Display Rush Order 5045: Overview"  area 26x185', "sbar  status  S: Consider the subsequent documents  (V1 081)"]) expect(again).toContain(line);
    expect(again).toContain('r16  table TCTRL_U_ERF_AUFTRAG "All items"  2 rows (2 with data on show), 109 columns: as listed before');
    expect(again).toContain("  row 1 r19: Item=20; Material=P-103; Order Quantity=20");
    expect(again).not.toContain("Item VBAP-POSNR");
    expect(again.length).toBeLessThan(overview.length * 0.75);
  });
  test("FB50: the second batch is answered with the changes, the table's columns as listed before", () => {
    const second = answer("fb50-entry", 3);
    expect(second).toStartWith("Ran 5 actions.");
    expect(second).toContain("CHANGED 6 of 16 lines on FB50");
    expect(second).toContain('~ r11  table TABLE "2 Items ( No entry variant selected )"  14 rows (2 with data on show), 9 columns: as listed before');
    expect(second).toContain("row 1 r14: G/L acct=[113100]; Short Text=Dte Bank (domestic)");
    expect(second).not.toContain("G/L acct ACGL_ITEM-HKONT |");
    expect(second).not.toContain("keys:");
  });
  test("FB50: the popup's own keys are given; the screen below's menu is as listed before", () => {
    const popup = answer("fb50-entry", 5);
    expect(popup).toContain("menu: as listed before");
    expect(popup).toContain("(behind the popup: its keys and toolbar are left out)");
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
    expect(fb50.slice(1)).toEqual(["NUMBERS 1.234,56  (decimal comma)", "NUMBERS 1.234,56  (decimal comma)", undefined, "NUMBERS 1.234,56  (decimal comma)", undefined]);
  });
});

describe("DIAG flows: what the answers cost", () => {
  test("no more than measured (characters of every answer of every flow)", () => {
    // 46,008 when last measured (origin/main: 50,166). A change that adds to the answers raises it: run
    // bun test/dev/diag-tokens.ts --show to see where, and raise the bound only when the text is worth its tokens.
    const total = [...answers.values()].flat().reduce((sum, m) => sum + m.answer.length, 0);
    expect(total).toBeLessThan(47_000);
  });
});
