/**
 * Ids written nearly right (SAP-56) on the SDK and replay paths: the act goes to the control the guard judged
 * (asJudged), and a near id judged a write is refused with writes off, with nothing acted. Synthetic sessions only.
 */
import { describe, expect, test } from "bun:test";
import { policyFromEnv } from "../src/core/guard.js";
import type { Action, Assessment } from "../src/core/types.js";
import { FORMAT, type SapTest } from "../src/record/format.js";
import { replay } from "../src/record/replay.js";
import { connect, Refused } from "../src/sdk/index.js";
import { FakeSurface } from "./fakes.js";

/** A surface that reads ctxtRF05L-BELNR as the field txtRF05L-BELNR, and ctxtZPOST as a control that posts. */
const nearly = (a: Action): Assessment => {
  if (a.id === "ctxtRF05L-BELNR") return { risk: "navigate", reason: "", resolved: "wnd[0]/usr/txtRF05L-BELNR" };
  if (a.id === "ctxtZPOST") return { risk: "commit", reason: 'link "Post document"', resolved: "wnd[0]/usr/txtZPOST" };
  return { risk: "navigate", reason: a.do };
};

function fake() {
  const surface = new FakeSurface("webgui");
  surface.add({ id: "chrome:1", system: "ABA", transaction: "FB02" }, { assess: nearly });
  return surface;
}

describe("SDK: the act goes to the control the guard judged", () => {
  test("set with a near id acts on the resolved id, with writes off", async () => {
    const surface = fake();
    const sap = await connect({ surfaces: [surface], write: "off" });
    await sap.set("ctxtRF05L-BELNR", "100");
    expect(surface.acts()).toEqual([expect.objectContaining({ do: "set", id: "wnd[0]/usr/txtRF05L-BELNR", value: "100" })]);
    await sap.close();
  });
  test("a near id judged a write is refused with writes off, and nothing is acted", async () => {
    const surface = fake();
    const sap = await connect({ surfaces: [surface], write: "off" });
    await expect(sap.press("ctxtZPOST")).rejects.toBeInstanceOf(Refused);
    expect(surface.acts()).toEqual([]);
    await sap.close();
  });
});

describe("replay: the act goes to the control the guard judged", () => {
  const recorded = (...actions: Action[]): SapTest =>
    ({ format: FORMAT, name: "near", recorded: { at: "now", surface: "webgui" }, start: {}, variables: {}, steps: actions.map((action) => ({ action })) }) as unknown as SapTest;
  const off = policyFromEnv({ SAP_WRITE: "off" });
  test("a recorded near id acts on the resolved id", async () => {
    const surface = fake();
    const driver = await surface.open(surface.sessions[0]!.info);
    await replay(driver, off, recorded({ do: "set", id: "ctxtRF05L-BELNR", value: "100" }), { pollMs: 5 });
    expect(surface.acts()).toEqual([expect.objectContaining({ do: "set", id: "wnd[0]/usr/txtRF05L-BELNR", value: "100" })]);
  });
  test("a recorded near id judged a write is refused with writes off, and nothing is acted", async () => {
    const surface = fake();
    const driver = await surface.open(surface.sessions[0]!.info);
    const r = await replay(driver, off, recorded({ do: "press", id: "ctxtZPOST" }), { pollMs: 5 });
    expect(JSON.stringify(r)).toContain("refused");
    // After the refusal the run may leave the transaction (/n); the press never reaches the driver.
    expect(surface.acts().filter((a) => a.do !== "okcode")).toEqual([]);
  });
});
