/**
 * SAP-162. "Stop and ask the user" and "stay on this screen" belong only where a named write (Save, Post, Create...) is
 * refused on a screen that may be open for change: the user saves there, and the agent must not lose their input. In
 * bench P2P-06 the same words on a refused tab-strip select (only not known to be safe) stopped agents one tab away from
 * the answer. Every other refusal says what was refused and what to do instead, so the agent goes on with the task.
 * Text only: every verdict stays as it was (the last tests). Synthetic assessments, no SAP data.
 */
import { describe, expect, test } from "bun:test";
import { decide, policyFromEnv, UNSURE } from "../../src/core/guard.js";
import type { Assessment } from "../../src/core/types.js";
import { writeRule } from "../../src/server.js";

const off = policyFromEnv({ SAP_WRITE: "off" });
const on = policyFromEnv({ SAP_WRITE: "on" });
const confirm = policyFromEnv({ SAP_WRITE: "confirm" });

/** The words that stop the agent where it is. */
const STOP = /stop and ask|stay on this|stay there|do not leave|another way/i;
/** A way to go on: the reads that still run, or the surface's own way round. */
const GO_ON = /only read|move or read|To read|go on/;

type Surface = boolean | "fiori" | "webdynpro";
const SURFACES: Surface[] = [false, "fiori", "webdynpro"];
const VISIBLE = [undefined, "window", "tab"] as const;

/** [named write?, assessment]: a write the server knows by its name, and ones only not known to be safe. */
const SHAPES: [boolean, Assessment][] = [
  [true, { risk: "commit", reason: 'button "Save (Ctrl+S)"' }],
  [true, { risk: "commit", reason: 'button "Yes": confirms a question', popup: "Save changes?" }],
  [false, { risk: "commit", reason: 'select on GuiTabStrip "Item Detail" is not known to be safe, so it is treated as a write' }],
  [false, { risk: "commit", reason: 'button "Catalog" is not known to be safe, so it is treated as a write', popup: "Restrict Value Range" }],
  [false, { risk: "commit", reason: 'button "Text View" is not known to be safe, so it is treated as a write', instead: "To read, switch to display mode first." }],
  [false, { risk: "commit", reason: "key Control+a is not a key the server knows" }],
];

const cases = function* () {
  for (const policy of [off, confirm])
    for (const [named, a] of SHAPES)
      for (const editing of [undefined, true, false])
        for (const surface of SURFACES)
          for (const visible of VISIBLE)
            for (const again of [false, true]) yield { policy, named, a: editing === undefined ? a : { ...a, editing }, editing, surface, visible, again };
};

describe('"stop and ask the user" only where a named write meets a screen open for change', () => {
  test("a named write on a screen the user sees, open for change or not read: stop and ask, stay", () => {
    for (const { policy, a, named, editing, surface, visible, again } of cases()) {
      if (!named || editing === false || !visible) continue;
      const v = decide(policy, { do: "press", id: "x" }, a, again, surface, visible);
      const what = JSON.stringify({ a, surface, visible, again });
      expect([what, v.run ? "" : v.refused]).toEqual([what, expect.stringMatching(/stop and ask the user/)]);
      expect([what, v.run ? "" : v.refused]).toEqual([what, expect.stringMatching(/Stay on this/)]);
    }
  });

  test("anything else: no word that stops the agent, and a way to go on", () => {
    for (const { policy, a, named, editing, surface, visible, again } of cases()) {
      if (named && editing !== false) continue;
      const v = decide(policy, { do: "press", id: "x" }, a, again, surface, visible);
      expect(v.run).toBe(false);
      const text = v.run ? "" : v.refused;
      const what = JSON.stringify({ a, surface, visible, again });
      expect([what, STOP.exec(text)?.[0]]).toEqual([what, undefined]);
      expect([what, GO_ON.test(text)]).toEqual([what, true]);
      // The hand-over is kept: the control the user presses is named, as a question for them, not an order to stop.
      if (visible) expect([what, /ask the user to press /.test(text)]).toEqual([what, true]);
    }
  });

  test("a function only not known to be safe, on a screen the user sees: the way that moves first, then the user's step if the task needs it", () => {
    const tab: Assessment = { risk: "commit", reason: 'select on GuiTabStrip "Item Detail" is not known to be safe, so it is treated as a write' };
    const text = (v: ReturnType<typeof decide>) => (v.run ? "" : v.refused);
    const first = text(decide(off, { do: "press", id: "x" }, tab, false, false, "window"));
    expect(first).toContain(UNSURE);
    expect(first).toContain('If it is the step the task needs, ask the user to press "Item Detail" (x) in their SAP window; say what you prepared.');
    expect(first.indexOf(UNSURE)).toBeLessThan(first.indexOf("ask the user"));
    // The lock is still said: the screen may be open for change.
    expect(first).toContain("The document stays locked until they save or leave");
    const again = text(decide(off, { do: "press", id: "x" }, tab, true, false, "window"));
    expect(again).toContain(UNSURE);
    expect(again).toContain("Do not retry it");
  });

  test("a function only not known to be safe on a popup: the way on is the popup's Cancel, on every screen and repeat", () => {
    // UNSURE's controls (a tab, Back) are not there while a popup is open (bench REP-03, REP-07).
    const catalog: Assessment = { risk: "commit", reason: 'button "Catalog" is not known to be safe, so it is treated as a write', popup: "Restrict Value Range" };
    for (const editing of [undefined, true, false])
      for (const visible of VISIBLE)
        for (const again of [false, true]) {
          const a = editing === undefined ? catalog : { ...catalog, editing };
          const v = decide(off, { do: "press", id: "x" }, a, again, false, visible);
          expect(v.run).toBe(false);
          const what = JSON.stringify({ editing, visible, again });
          expect([what, /(go on without it|To leave it), close the popup "Restrict Value Range"/.test(v.run ? "" : v.refused)]).toEqual([what, true]);
        }
  });

  test("a named write on a screen with nothing open for change: the user's step, and the reads go on", () => {
    const save: Assessment = { risk: "commit", reason: 'button "Save (Ctrl+S)"', editing: false };
    for (const visible of ["window", "tab"] as const) {
      const v = decide(off, { do: "press", id: "x" }, save, false, false, visible);
      expect(v.run ? "" : v.refused).toContain(`This step is left to the user: ask the user to press "Save (Ctrl+S)" (x) in their SAP ${visible}`);
      expect(v.run ? "" : v.refused).toContain("actions that only read (Display, Back, another tab or list) still run");
    }
  });

  test("the instructions with writing off: stay only where the refusal says to stop; else do what it says instead and go on", () => {
    const rule = writeRule(off);
    expect(rule).not.toContain("Do not look for another way");
    expect(rule).toContain("where it says stop, ask the user to press the control it names and stay;");
    expect(rule).toContain("leave without saving (okcode /n) to release the lock");
    expect(rule).toContain("else do what it says and go on.");
  });
});

describe("the verdicts stay: every write is refused, the read beside it runs", () => {
  test("with writes off each shape is refused on every surface, screen and repeat; a tab or a scroll beside it runs", () => {
    for (const { policy, a, surface, visible, again } of cases()) {
      expect(decide(policy, { do: "press", id: "x" }, a, again, surface, visible).run).toBe(false);
      expect(decide(policy, { do: "select", id: "tab" }, { risk: "navigate", reason: "tab", ...(a.editing === undefined ? {} : { editing: a.editing }) }, again, surface, visible).run).toBe(true);
      expect(decide(policy, { do: "scroll", id: "grid" }, { risk: "read", reason: "scroll" }, again, surface, visible).run).toBe(true);
    }
  });
  test("with writes on each shape runs, as before", () => {
    for (const { a, surface, visible, again } of cases()) expect(decide(on, { do: "press", id: "x" }, a, again, surface, visible).run).toBe(true);
  });
});
