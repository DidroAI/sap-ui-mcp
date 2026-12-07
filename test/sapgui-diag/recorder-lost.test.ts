/**
 * SAP-10: the recorder used up the signal that SAP's answer was lost. On the DIAG method a look after a lost answer
 * takes the last screen read as the state and says so once (a NOTE); the server stops the next action on it
 * (batch.ts lostAnswer). The recorder reads the screen after each step: that look took the NOTE, so the agent's
 * next action ran on a state nobody had seen. Its looks now keep it.
 */
import { describe, expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { normalizeAction } from "../../src/core/action.js";
import { Recorder } from "../../src/record/recorder.js";
import { idItem, message, windowStart } from "../diag/build.js";
import { fakeDriver, screen, win } from "./fake-driver.js";

const NOTE = "NOTE SAP's answer to the last step was lost";

describe("the recorder does not use up a lost answer (DIAG)", () => {
  test("after a recorded step whose answer was lost, the next look still says so, and the next action is refused until then", async () => {
    const f = fakeDriver(screen([win({ title: "Display Order", program: "SAPMZA03", dynpro: "0100" })]));
    await f.d.refresh();
    const recorder = new Recorder({ dir: await mkdtemp(join(tmpdir(), "saplost-rec-")), auto: false, by: "test", trace: { screens: true } });
    await recorder.start(f.d, f.d.info, "lost");
    await recorder.act(f.d, normalizeAction({ do: "key", key: 0 }), "navigate", async () => {
      // The step's request leaves and its answer is lost on the connection.
      f.traffic.client(message([windowStart(), idItem(0x04, 0x26, [0, 0, 0, 1])], { info: 0 }));
      f.traffic.trouble(0);
      return "key Enter";
    });
    // The next action is refused: the state is not known.
    await expect(f.d.act({ do: "key", key: 0 })).rejects.toThrow("any sap_look, with or without an id");
    // The agent's look sees the NOTE once and takes that screen as the state.
    expect(await f.d.look({ compact: true })).toContain(NOTE);
    expect(await f.d.look({ compact: true })).not.toContain(NOTE);
  });
  test("a kept look says it and keeps it", async () => {
    const f = fakeDriver(screen([win({ title: "Display Order", program: "SAPMZA03", dynpro: "0100" })]));
    await f.d.refresh();
    f.traffic.client(message([windowStart(), idItem(0x04, 0x26, [0, 0, 0, 1])], { info: 0 }));
    f.traffic.trouble(0);
    expect(await f.d.look({ compact: true, keep: true })).toContain(NOTE);
    expect(f.traffic.troubled(0)).toBe(true);
    expect(await f.d.look({ compact: true })).toContain(NOTE);
    expect(f.traffic.troubled(0)).toBe(false);
  });
});
