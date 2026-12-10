/**
 * DIAG: the function keys are "read whole" (DiagWindow.keysRead) only when every entry of their item was read. The
 * guard trusts a missing F8 as "not active" only then (sapgui-diag assessDiag). Synthetic traffic (build.ts).
 */
import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../../src/core/action.js";
import { DiagDecoder } from "../../src/diag/decoder.js";
import type { DiagScreen } from "../../src/diag/screen.js";
import { assessDiag } from "../../src/sapgui-diag/index.js";
import { END, idItem, keys, message, screenHead, windowStart } from "./build.js";

function screens(...msgs: Buffer[][]): DiagScreen[] {
  const decoder = new DiagDecoder();
  const out: DiagScreen[] = [];
  decoder.onScreen = (s) => void out.push(s);
  for (const items of msgs) decoder.push(1, message(items));
  return out;
}

const F8 = normalizeAction({ do: "key", key: 8 });
const KEYS: [number, string, string?][] = [
  [3, "Back", "Back   (F3)"],
  [5, "Refresh", "Refresh   (F5)"],
];

describe("DIAG: function keys read whole", () => {
  test("every entry read: keysRead, and an F8 not among them is not active", () => {
    const [s] = screens([...screenHead(), keys(4, KEYS), END]);
    expect(s?.windows[0]?.keysRead).toBe(true);
    expect(assessDiag(s as DiagScreen, F8).reason).toBe("key 8: F8 is not active on this screen");
  });
  test("a key item cut short (a damaged entry after F5): not read whole, and F8 with no words is a write", () => {
    const whole = keys(4, KEYS);
    // The same item with a broken entry at its end: the reader stops there.
    const body = Buffer.concat([whole.subarray(7), Buffer.from([0x00, 0x05, 1, 2, 3])]);
    const cut = idItem(0x0b, 4, body, true);
    const [s] = screens([...screenHead(), cut, END]);
    expect(s?.windows[0]?.keys.map((k) => k.vkey)).toEqual([3, 5]);
    expect(s?.windows[0]?.keysRead).toBeUndefined();
    expect(assessDiag(s as DiagScreen, F8).risk).toBe("commit");
  });
  test("only the toolbar read: F8 missing proves nothing", () => {
    const [s] = screens([...screenHead(), keys(3, KEYS), END]);
    expect(s?.windows[0]?.keysRead).toBeUndefined();
    expect(assessDiag(s as DiagScreen, F8).risk).toBe("commit");
  });
  test("a window sent again without its keys keeps them and keysRead", () => {
    const out = screens([...screenHead(), keys(4, KEYS), END], [windowStart({ update: true }), END]);
    expect(out[1]?.windows[0]?.keysRead).toBe(true);
  });
});
