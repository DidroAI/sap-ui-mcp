/**
 * The answers on a Fiori page (bench 2026-12-07): a diff counted "48 of 45 lines" (the gone lines with the
 * changed ones); a diff where most lines changed was followed by a look; the launchpad's shell bar line came
 * again with every whole view. Synthetic views.
 */
import { describe, expect, test } from "bun:test";
import { diffViews } from "../../src/core/diff.js";
import { Views } from "../../src/core/views.js";
import { poGeneral, poItems } from "../fixtures/fiori-views.js";

const SHELL = 'SHELL #shellbar:toggle-search "Open Search" | #shellbar:help "Help" | #backBtn "Back"';
const page = (title: string, controls: string[]) => ["FIORI  Synthetic-display  system XYZ/100", `PAGE ${title} (#Synthetic-display)`, SHELL, ...controls].join("\n");
const fields = (n: number, value: string, from = 0) => Array.from({ length: n }, (_, i) => `Input #f${i + from} "Field ${i + from}": "${value}"`);

describe("a Fiori diff", () => {
  test('counts the changed lines of the new view, and the gone ones apart ("48 of 45" no more)', () => {
    const before = page("P", [...fields(10, "a"), ...fields(30, "x", 100)]);
    const after = page("P", [...fields(10, "b"), ...fields(5, "y", 200)]);
    const d = diffViews(before, after);
    expect(d.text.split("\n")[0]).toStartWith("CHANGED 15 of 18 lines (30 gone) on ");
    expect(d.changed).toBeLessThanOrEqual(d.total ?? 0);
  });

  test("most lines changed: the page whole; a few: the diff", () => {
    const v = new Views();
    v.present("s", page("P", fields(20, "a")));
    expect(v.acted("s", page("P", [...fields(5, "a"), ...fields(15, "b", 5)]))).toStartWith("This is the whole screen.");
    const few = v.acted("s", page("P", [...fields(5, "a"), ...fields(14, "b", 5), 'Input #f19 "Field 19": "c"']));
    expect(few).toStartWith("CHANGED 1 of 23 lines");
  });

  test("more than half the lines changed, the diff short beside a long unchanged header: the page whole", () => {
    const head = Array.from({ length: 6 }, (_, i) => `Text #h${i}: "${"long unchanged header text ".repeat(12)}"`);
    const v = new Views();
    v.present("s", page("P", [...head, ...fields(11, "a")]));
    const after = page("P", [...head, ...fields(11, "b")]);
    // Only the more-than-half rule sends it whole: the diff is short beside the view.
    const d = diffViews(page("P", [...head, ...fields(11, "a")]), after);
    expect(d.changed * 2).toBeGreaterThan(d.total ?? 0);
    expect(d.text.length).toBeLessThan(after.length * 0.6);
    expect(v.acted("s", after)).toStartWith("This is the whole screen.");
  });
});

describe("the shell bar line", () => {
  test("is said once: a whole view after one with the same shell bar says it is as before", () => {
    const v = new Views();
    const first = v.acted("s", page("One", fields(3, "a")));
    expect(first).toContain(SHELL);
    const second = v.acted("s", page("Two", fields(3, "b", 50)));
    expect(second).toStartWith("This is the whole screen.");
    expect(second).toContain("\nSHELL as before\n");
    expect(second).not.toContain(SHELL);
  });

  test("a changed shell bar comes whole; a diff after an 'as before' does not count the shell bar as changed", () => {
    const v = new Views();
    v.acted("s", page("One", fields(3, "a")));
    v.acted("s", page("Two", fields(8, "b", 50)));
    const d = v.acted("s", page("Two", [...fields(7, "b", 50), 'Input #f57 "Field 57": "c"']));
    expect(d).toStartWith("CHANGED 1 of");
    expect(d).not.toContain("SHELL");
    const other = page("Three", fields(3, "z", 90)).replace(SHELL, 'SHELL #shellbar:help "Help"');
    expect(v.acted("s", other)).toContain('SHELL #shellbar:help "Help"');
  });

  test("an explicit look of the whole screen keeps the line whole", () => {
    const v = new Views();
    v.present("s", page("One", fields(3, "a")));
    expect(v.present("s", page("Two", fields(3, "b", 50)), true)).toContain(SHELL);
  });

  test("a section tab of an object page, fewer than half its lines changed: still the diff", () => {
    const v = new Views();
    v.present("s", poGeneral, true);
    const d = v.acted("s", poItems);
    expect(d).toStartWith("CHANGED 20 of 65 lines (25 gone) on ");
    expect(d.length).toBeLessThan(poItems.length / 2);
  });
});
