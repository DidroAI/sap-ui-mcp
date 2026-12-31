/**
 * A write the guard refuses in a script or test (SAP_WRITE=off) is handed over as in sap_act: on a session the user
 * sees (their SAP GUI window, a tab of a browser that shows) the step is left on the screen for them; on one nobody
 * sees (a headless SAP window) the values are given to enter elsewhere. Before, the SDK never said whether the
 * session is seen, so every refusal told the reader to leave with /n, also under a PREPARED test that leaves the
 * screen to the person (0.9.0 hunt: runner-prepared-block-says-leave-without-saving). Text only: no verdict changes.
 */
import { describe, expect, test } from "bun:test";
import { decide, policyFromEnv } from "../../src/guard/guard.js";
import type { Action, Assessment } from "../../src/core/types.js";
import { connect, Refused } from "../../src/sdk/index.js";
import { withPollMs } from "../../src/sdk/session.js";
import { FakeSap } from "../helpers/record-fakes.js";

const NOT_SEEN = "so they can enter it in their own SAP";
const LEAVE = "leave without saving to release the lock";

/** ZA01 filled in, then Save with writes off: the refusal. */
async function refusedSave(fake: FakeSap, env: Record<string, string> = {}): Promise<Refused> {
  const sap = await connect(withPollMs({ surfaces: [fake], write: "off", env }, 5));
  await sap.okcode("/nZA01");
  await sap.set("ctxtZORD-KUNNR", "2200");
  await sap.key(0);
  const e = await sap.key(11).catch((x: unknown) => x);
  await sap.close();
  expect(e).toBeInstanceOf(Refused);
  return e as Refused;
}

describe("the SDK tells the guard whether the user sees the session", () => {
  test("a browser tab that shows: the step is left on the screen, in the user's tab", async () => {
    const fake = new FakeSap("webgui");
    const e = await refusedSave(fake);
    expect(e.message).toContain("in their SAP tab");
    expect(e.message).toContain("Stay on this screen");
    expect(e.message).not.toContain(NOT_SEEN);
    expect(e.message).not.toContain(LEAVE);
    // The step a PREPARED test leaves to the person is the same as before.
    expect(e.prepared).toContain("Save");
    expect(fake.orders.size).toBe(1);
  });

  test("an SAP GUI window: in the user's window", async () => {
    const e = await refusedSave(new FakeSap("sapgui"));
    expect(e.message).toContain("in their SAP window");
    expect(e.message).toContain("Stay on this screen");
    expect(e.message).not.toContain(NOT_SEEN);
    expect(e.message).not.toContain(LEAVE);
  });

  test("a headless SAP window nobody sees: the values to enter elsewhere, and how to leave, as before", async () => {
    const fake = new FakeSap("webgui");
    const e = await refusedSave(fake, { SAP_BROWSER: "launch", SAP_CHROME_HEADLESS: "on" });
    expect(e.message).toContain(NOT_SEEN);
    expect(e.message).toContain(LEAVE);
    expect(e.message).not.toContain("in their SAP tab");
    expect(fake.orders.size).toBe(1);
  });

  test("an SAP GUI window is seen whatever the browser's settings say", async () => {
    const e = await refusedSave(new FakeSap("sapgui"), { SAP_BROWSER: "launch", SAP_CHROME_HEADLESS: "on" });
    expect(e.message).toContain("in their SAP window");
  });

  test("with writes on the save runs, as before", async () => {
    const fake = new FakeSap("webgui");
    const sap = await connect(withPollMs({ surfaces: [fake], env: {} }, 5));
    await sap.okcode("/nZA01");
    await sap.set("ctxtZORD-KUNNR", "2200");
    await sap.key(0);
    await sap.key(11);
    await sap.close();
    expect(fake.orders.size).toBe(2);
  });
});

describe("where the user sees the session changes the words of a refusal, never the verdict", () => {
  const off = policyFromEnv({ SAP_WRITE: "off" });
  const on = policyFromEnv({ SAP_WRITE: "on" });
  const actions: Action[] = [
    { do: "key", key: 11 },
    { do: "press", id: "wnd[0]/tbar[0]/btn[11]" },
    { do: "okcode", value: "/nVA03" },
    { do: "okcode", value: "/nex" },
    { do: "set", id: "ctxtVBAK-VBELN", value: "1" },
    { do: "open", app: "#SalesOrder-display" },
  ];
  const assessments: Assessment[] = [
    { risk: "read", reason: "look" },
    { risk: "navigate", reason: "Enter" },
    { risk: "commit", reason: "key 11: Save" },
    { risk: "commit", reason: 'the button "Post" is not known to be safe' },
    { risk: "commit", reason: "key 8 has no button here, so what it does is unknown" },
    { risk: "commit", reason: "key 11: Save", editing: false },
    { risk: "commit", reason: 'Enter on the popup "Save changes?"', popup: "Save changes?" },
    { risk: "commit", reason: "/nex ends the logon", closes: true },
    { risk: "navigate", reason: "a debugger step", refusal: "the debugger is not the agent's." },
  ];
  test("every assessment: run or refused alike, seen or not, on every surface", () => {
    let refused = 0;
    let ran = 0;
    for (const policy of [off, on])
      for (const action of actions)
        for (const assessment of assessments)
          for (const again of [false, true])
            for (const surface of [false, "fiori", "webdynpro"] as const) {
              const base = decide(policy, action, assessment, again).run;
              for (const visible of [undefined, "window", "tab"] as const) expect(decide(policy, action, assessment, again, surface, visible).run).toBe(base);
              if (base) ran++;
              else refused++;
            }
    // Both ways: the matrix holds actions that run and actions that are refused.
    expect(ran).toBeGreaterThan(50);
    expect(refused).toBeGreaterThan(50);
  });
});
