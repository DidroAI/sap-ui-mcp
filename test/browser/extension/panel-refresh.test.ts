/**
 * The side panel polls the extension's state every second and on tab events and actions: one request at a
 * time, the last state drawn last. A row's note stays its full time when a newer one replaces it.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const panel = readFileSync(resolve(import.meta.dir, "../../../extension/panel.js"), "utf8");

/** The source from `from` to the end of the function `fn` (a top-level function ends at "\n}\n"). */
function slice(from: string, fn: string): string {
  const start = panel.indexOf(from);
  const end = panel.indexOf("\n}\n", panel.indexOf(fn, start));
  expect(start).toBeGreaterThanOrEqual(0);
  return panel.slice(start, end + 2);
}

describe("the panel's refresh", () => {
  test("one state request at a time; a refresh asked meanwhile runs once after it, and draws the last state", async () => {
    const answers: ((s: number) => void)[] = [];
    let inFlight = 0;
    let most = 0;
    const drawn: number[] = [];
    const send = () =>
      new Promise<number>((r) => {
        most = Math.max(most, ++inFlight);
        answers.push((s) => {
          inFlight--;
          r(s);
        });
      });
    const refresh = new Function("send", "render", "showView", "setStatus", `let activeTabId = 1;\n${slice("let refreshing = null;", "function refresh(")}\nreturn refresh;`)(
      send,
      (s: number) => drawn.push(s),
      () => {},
      () => {},
    ) as () => Promise<void>;
    const first = refresh();
    const second = refresh();
    const third = refresh();
    expect(answers).toHaveLength(1);
    answers[0]!(1);
    await Bun.sleep(0);
    expect(answers).toHaveLength(2);
    answers[1]!(2);
    await Promise.all([first, second, third]);
    expect(most).toBe(1);
    expect(drawn).toEqual([1, 2]);
    // Idle again: the next one asks at once.
    const fourth = refresh();
    expect(answers).toHaveLength(3);
    answers[2]!(3);
    await fourth;
    expect(drawn).toEqual([1, 2, 3]);
  });
});

describe("the panel's notes", () => {
  test("a newer note on the same row is not taken away by the older note's timer", async () => {
    const notes = new Map<string, { text: string }>();
    const flash = new Function("notes", "announce", "render", `let state = null; let editing = null;\n${slice("const noteTimers = new Map();", "function flash(")}\nreturn flash;`)(
      notes,
      () => {},
      () => {},
    ) as (id: string, note: { text: string }, ms: number) => void;
    flash("s1", { text: "Opened." }, 20);
    await Bun.sleep(10);
    const newer = { text: "Logged on." };
    flash("s1", newer, 60);
    await Bun.sleep(25);
    expect(notes.get("s1")).toBe(newer);
    await Bun.sleep(50);
    expect(notes.has("s1")).toBe(false);
  });
});
