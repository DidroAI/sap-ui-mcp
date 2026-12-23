/**
 * The tools on a session that does not come back (core/stuck.ts): sap_look, sap_act and sap_use answer as before twice,
 * and from the third such answer in a row, 15 s after the first, they start with the line that says to stop. In the
 * open-ended set of the M5 check, runs went on for 16 to 26 calls on such a tab: looks, full looks, the same okcode
 * with a longer "timeout", sap_use, and every answer said to look again.
 */
import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { TabFrozen } from "../../src/browser/frozen.js";
import { policyFromEnv } from "../../src/core/guard.js";
import { createServer } from "../../src/server.js";
import { STILL_WORKING } from "../../src/webgui/index.js";
import { FakeSurface } from "../helpers/fakes.js";

const HEAD = "TRANSACTION SMEN  PROGRAM SAPLSMTR_NAVIGATION  SCREEN 100  SYSTEM S4H (300)";
const LIVE = `${HEAD}\nWINDOW wnd[0]  "SAP Easy Access"\nwnd[0]/tbar[0]/okcd  command-field`;
const LOCKED = `${LIVE}\n${STILL_WORKING}`;
const STOP = /^NOTE answer (\d+) in a row \((\d+) s\) that says /;

/** `minMs`: the least time from the first such answer to the one that says to stop (15 s in the product). */
async function session(surfaceName: "webgui" | "fiori" = "webgui", minMs = 40) {
  const surface = new FakeSurface(surfaceName);
  const s = surface.add({ id: "chrome:1", system: "S4H", client: "300", transaction: "SMEN" });
  s.view = LIVE;
  s.fullView = LIVE;
  // busyWaitMs: an action waits 30 ms for SAP, not 15 s.
  const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off" }), surfaces: [surface], pollMs: 5, busyWaitMs: 30, stuckMinMs: minMs });
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text?: string }[] };
    return { error: r.isError === true, text: r.content.map((c) => c.text ?? "").join("\n") };
  };
  /** Time goes on between two calls, as an agent's turns do: more than half of `minMs`. */
  const later = () => new Promise((r) => setTimeout(r, 25));
  return { surface, s, call, later };
}

describe("a Web GUI page that stays locked", () => {
  test("looks: two as before, the third says to stop; the screen below is the answer as it was", async () => {
    const { s, call, later } = await session();
    await call("sap_look");
    s.view = LOCKED;
    s.fullView = LOCKED;
    const first = await call("sap_look");
    expect(first.text).toContain("NOTE SAP is still working on a step");
    expect(first.text).not.toMatch(STOP);
    await later();
    const second = await call("sap_look");
    expect(second.text).not.toMatch(STOP);
    await later();
    const third = await call("sap_look", { full: true });
    expect(third.text).toMatch(/^NOTE answer 3 in a row \(\d+ s\) that says SAP is still working on a step in this tab, and nothing changed: another look or action will not change it, whatever the text below says\. Stop working in this session and tell the user/);
    expect(third.text).toContain(LOCKED);
    expect(third.error).toBe(false);
  });

  test("an action meanwhile is not run, as before, and its answer counts: look, act, act", async () => {
    const { surface, s, call, later } = await session();
    await call("sap_look");
    s.view = LOCKED;
    expect((await call("sap_look")).text).not.toMatch(STOP);
    await later();
    const act = await call("sap_act", { do: "okcode", value: "/nVL06O", timeout: 120 });
    expect(act.error).toBe(true);
    expect(act.text).toStartWith("Not run: SAP is still working on a step sent before this action");
    await later();
    const again = await call("sap_act", { do: "okcode", value: "/nVL06O", timeout: 600 });
    expect(again.error).toBe(true);
    expect(again.text).toMatch(STOP);
    expect(again.text).toContain("\nNot run: SAP is still working on a step sent before this action");
    // Nothing was sent while SAP worked, with the line or without.
    expect(surface.acts()).toEqual([]);
  });

  test("a batch, sap_use and a look answered as a diff count too", async () => {
    const { surface, s, call, later } = await session();
    await call("sap_look");
    s.view = LOCKED;
    const batch = await call("sap_act", { actions: [{ do: "okcode", value: "/nVA03" }, { do: "key", key: "Enter" }] });
    expect(batch.text).not.toMatch(STOP);
    await later();
    expect((await call("sap_use", { session: "1" })).text).not.toMatch(STOP);
    await later();
    // The view is the one given before: the answer may be a diff without the NOTE, the screen read still has it.
    const third = await call("sap_look", { diff: true });
    expect(third.text).toMatch(STOP);
    expect(surface.acts()).toEqual([]);
  });

  test("answers that read no screen (a call refused for its shape, sap_sessions) neither count nor end the row", async () => {
    const { s, call, later } = await session();
    await call("sap_look");
    s.view = LOCKED;
    await call("sap_look");
    await later();
    const shape = await call("sap_act", { newSession: "VA03", do: "look" });
    expect(shape.text).toContain("beside newSession");
    expect(shape.text).not.toMatch(STOP);
    expect((await call("sap_sessions")).text).not.toMatch(STOP);
    await call("sap_look");
    await later();
    expect((await call("sap_look")).text).toMatch(STOP);
  });

  test("SAP answers after all: the next answer is the screen, with no line, and the row starts over", async () => {
    const { s, call, later } = await session();
    await call("sap_look");
    s.view = LOCKED;
    for (let i = 0; i < 3; i++) {
      await call("sap_look");
      await later();
    }
    expect((await call("sap_look")).text).toMatch(STOP);
    s.view = `${LIVE}\nwnd[0]/sbar  status  S: done`;
    const back = await call("sap_look");
    expect(back.text).not.toMatch(STOP);
    expect(back.text).toContain("S: done");
    // An action runs again.
    const act = await call("sap_act", { do: "key", key: "Enter" });
    expect(act.error).toBe(false);
    expect(act.text).not.toMatch(STOP);
    s.view = LOCKED;
    expect((await call("sap_look")).text).not.toMatch(STOP);
    await later();
    await later();
    expect((await call("sap_look")).text).not.toMatch(STOP);
    expect((await call("sap_look")).text).toMatch(STOP);
  });

  test("answers within the least time are not enough, however many", async () => {
    const { s, call } = await session("webgui", 60_000);
    await call("sap_look");
    s.view = LOCKED;
    for (let i = 0; i < 5; i++) expect((await call("sap_look")).text).not.toMatch(STOP);
  });
});

describe("a tab that does not answer at all", () => {
  test("the third answer that says so says to stop", async () => {
    const { s, call, later } = await session("fiori");
    await call("sap_look");
    const since = Date.now();
    Object.defineProperty(s, "view", {
      get: () => {
        throw new TabFrozen(since);
      },
    });
    const first = await call("sap_look");
    expect(first.error).toBe(true);
    expect(first.text).toStartWith("The tab does not answer (no answer for");
    await later();
    expect((await call("sap_look")).text).not.toMatch(STOP);
    await later();
    const third = await call("sap_look");
    expect(third.error).toBe(true);
    expect(third.text).toMatch(/^NOTE answer 3 in a row \(\d+ s\) that says this tab does not answer, and nothing changed:/);
    expect(third.text).toContain("\nThe tab does not answer (no answer for");
  });
});
