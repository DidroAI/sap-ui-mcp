/** The "value" of a check, and of a select with a row (src/core/tick.ts): one reading for every surface. */
import { describe, expect, test } from "bun:test";
import { tickOf, wantsOn } from "../../src/core/tick.js";

describe("tick", () => {
  test("on, off, and no value at all, which ticks", () => {
    for (const v of [true, "true", "True", "x", "X", "on", "yes", "Yes", 1, "1", " x ", undefined, null]) expect([v, wantsOn(v)]).toEqual([v, true]);
    for (const v of [false, "false", "False", "off", "Off", "no", 0, "0", "", " "]) expect([v, wantsOn(v)]).toEqual([v, false]);
  });

  test("a value that is neither is refused with the values there are", () => {
    for (const v of ["maybe", "-", 2, "checked"]) {
      expect(tickOf(v)).toBeUndefined();
      expect(() => wantsOn(v)).toThrow("says neither on nor off");
    }
    expect(() => wantsOn("maybe")).toThrow('true ticks or selects (also "x", "on", "yes", 1), false clears (also "off", "no", 0, "")');
  });
});
