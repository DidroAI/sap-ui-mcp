/**
 * The side panel shows two kinds of step: one that ran and one the server refused. Confirm mode is
 * gone from the server, so a step in any other state (an older server's `waiting` or `declined`)
 * is never recorded: shown as a plain row, it would say a save ran that did not.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const dir = resolve(import.meta.dir, "../../../extension");
const bg = readFileSync(resolve(dir, "background.js"), "utf8");
const panel = readFileSync(resolve(dir, "panel.js"), "utf8");
const css = readFileSync(resolve(dir, "panel.css"), "utf8");

/** background.js's onServerNote, run on its own with a stand-in for chrome.storage.session. */
function notes() {
  const start = bg.indexOf("function onServerNote(");
  const fn = bg.slice(start, bg.indexOf("\n}\n", start) + 2);
  const str = bg.match(/^const str = .*$/m)![0];
  const chrome = { storage: { session: { set: () => Promise.resolve() } } };
  return new Function(
    "chrome",
    `const ACTIVITY_MAX = 80; let panelInfo = null; let activity = []; ${str}\n${fn}
     return { note: onServerNote, activity: () => activity, panelInfo: () => panelInfo };`,
  )(chrome) as { note: (m: unknown) => void; activity: () => { state: string; do: string }[]; panelInfo: () => { policy: { write: string } } | null };
}

describe("the panel's steps", () => {
  test("a step that ran or was refused is kept; any other state is dropped", () => {
    const n = notes();
    n.note({ type: "activity", state: "ran", do: "set", label: "Order", value: "4711" });
    n.note({ type: "activity", state: "refused", do: "key", value: "11" });
    for (const state of ["waiting", "declined", undefined, "", 1]) n.note({ type: "activity", state, do: "key", value: "11" });
    expect(n.activity().map((e) => e.state)).toEqual(["ran", "refused"]);
  });

  test("the write policy is on or off; an older server's confirm says nothing", () => {
    const n = notes();
    for (const [write, shown] of [["on", "on"], ["off", "off"], ["confirm", ""], [undefined, ""]] as const) {
      n.note({ type: "panel", agent: "Codex", policy: { write } });
      expect(n.panelInfo()!.policy.write).toBe(shown);
    }
  });

  test("the panel has no row, status or setting left from confirm mode", () => {
    for (const gone of ['"waiting"', '"declined"', "WAIT_MS", "say yes", "wants to save", "confirm: "]) expect(panel).not.toContain(gone);
    expect(css).not.toMatch(/\.act-row\.(waiting|declined)/);
  });
});
