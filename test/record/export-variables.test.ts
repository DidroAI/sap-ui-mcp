/**
 * Exports read only declared names: the test's variables, and a captured value once its step has run.
 * Any other `${...}` in recorded text is text, as SAP showed it.
 */
import { describe, expect, test } from "bun:test";
import { exportTest } from "../../src/record/export/index.js";
import { FORMAT, parseTest, type SapTest } from "../../src/record/format.js";

function recording(surface = "webgui", method?: string): SapTest {
  const id = "wnd[0]/usr/txtF";
  return parseTest(
    JSON.stringify({
      format: FORMAT,
      name: "vars",
      recorded: { at: "2026-12-09T00:00:00Z", surface, ...(method ? { method } : {}) },
      start: { transaction: "ZA01", program: "P", screen: "100" },
      variables: { order: { value: "19097" } },
      steps: [
        { action: { do: "set", id, value: "${order} ${price} ${later}" }, target: { id } },
        { action: { do: "key", key: 0 }, capture: [{ var: "later", from: "status", pattern: "(\\d+)" }], expect: [{ check: "status", op: "contains", value: "${later} ${cost}" }] },
        { action: { do: "set", id, value: "${later}" }, target: { id } },
      ],
    }),
  );
}

describe("exports: only declared names become references", () => {
  test("Playwright keeps an unknown ${...} as text, and reads a capture only after it", () => {
    const p = exportTest(recording(), "playwright").text;
    expect(p).toContain("await type(page, sid(page, \"wnd[0]/usr/txtF\"), `${vars.order} \\${price} \\${later}`);");
    expect(p).toContain("toContain(`${vars.later} \\${cost}`)");
    expect(p).toContain("await type(page, sid(page, \"wnd[0]/usr/txtF\"), `${vars.later}`);");
    expect(p).not.toContain("vars.price");
    expect(p).not.toContain("vars.cost");
  });

  test("VBScript keeps an unknown ${...} as text, and reads a capture only after it", () => {
    const v = exportTest(recording("sapgui"), "vbs").text;
    expect(v).toContain('.text = v_order & " ${price} ${later}"');
    expect(v).toContain('"contains", v_later & " ${cost}"');
    expect(v).toContain('session.findById("wnd[0]/usr/txtF").text = v_later\r\n');
    expect(v).not.toContain("v_price");
    expect(v).not.toContain("v_cost");
  });

  test("a recorded default is the recorded text, never a reference", () => {
    const t = recording("sapgui");
    t.variables.order = { value: "${price}" };
    expect(exportTest(t, "vbs").text).toContain('v_order = Var("order", "${price}")');
  });
});

describe("Playwright refuses a DIAG recording", () => {
  test("its ids are SAP field names, not scripting ids", () => {
    expect(() => exportTest(recording("sapgui", "diag"), "playwright")).toThrow("DIAG");
    expect(() => exportTest(recording("sapgui", "diag"), "playwright-sap")).toThrow("Export it as sap-ts");
  });
});

describe("the words of a scroll", () => {
  test("say where it goes, from its to", async () => {
    const { doing } = await import("../../src/record/export/words.js");
    const say = (to?: unknown) => doing({ action: { do: "scroll", id: "wnd[0]/usr/tblT", ...(to === undefined ? {} : { to }) } });
    expect([say("prev"), say("first"), say("last"), say(4), say("right"), say()]).toEqual(["Scroll up", "Scroll to the top", "Scroll to the bottom", "Scroll to row 5", "Scroll right", "Scroll down"]);
  });
});
