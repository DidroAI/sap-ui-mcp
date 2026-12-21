/**
 * An id the agent wrote for a screen its batch led to, and that is not on it (0.8.3 release check: 35 of 177 failed
 * calls, most right after an okcode: "MARA-MATNR" on MM02's first screen, whose field is ctxtRMMG1-MATNR). The agent
 * never saw that screen: the batch ends there as after any step that leads to another screen (batch-runner.ts
 * goesOnAfter), with the new screen and the closest ids, and is not answered as a failed action. An unknown id on the
 * screen the agent saw stays a failure, and a refusal is never turned into a stop.
 * The real server on a fake surface; synthetic screens, no SAP data.
 */
import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { policyFromEnv } from "../../src/core/guard.js";
import { ActionError } from "../../src/core/types.js";
import { createServer } from "../../src/server.js";
import { type FakeSession, FakeSurface } from "../helpers/fakes.js";

/** A fake SAP GUI session: the easy access menu, an okcode /nMM02 draws MM02's first screen. */
function sapgui(): { surface: FakeSurface; s: FakeSession } {
  const surface = new FakeSurface("sapgui");
  const s = surface.add({ id: "sapgui:1", system: "ECC", client: "800", transaction: "SMEN" });
  const draw = (tcode: string, program: string, screen: string, title: string, ids: string[]) => {
    s.info.transaction = tcode;
    s.view = [`TRANSACTION ${tcode}  PROGRAM ${program}  SCREEN ${screen}  SYSTEM ECC (800)`, `WINDOW wnd[0]  "${title}"`, "okcd  command-field", ...ids.map((i) => `${i}  field`)].join("\n");
    s.fullView = s.view;
  };
  draw("SMEN", "SAPLSMTR_NAVIGATION", "101", "SAP Easy Access", []);
  let ids: string[] = [];
  s.onAct = (a) => {
    if (a.do === "okcode" && a.value === "/nMM02") {
      ids = ["ctxtRMMG1-MATNR", "ctxtRMMG1-WERKS"];
      draw("MM02", "SAPLMGMM", "60", "Change Material (Initial Screen)", ids);
    }
  };
  s.assess = (a) => {
    if (typeof a.id === "string" && a.id !== "okcd" && !ids.includes(a.id)) throw new ActionError(`No control "${a.id}" on this screen (closest: ctxtRMMG1-MATNR (Material)). Use an id from sap_look (the screen may have changed).`);
    return { risk: a.do === "key" && a.key === 11 ? "commit" : "navigate", reason: a.do };
  };
  return { surface, s };
}

async function serve(surface: FakeSurface) {
  const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off" }), surfaces: [surface], pollMs: 5 });
  const client = new Client({ name: "test", version: "0" });
  const [x, y] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(x), client.connect(y)]);
  const call = async (args: Record<string, unknown>) => {
    const r = (await client.callTool({ name: "sap_act", arguments: args })) as { isError?: boolean; content: { text?: string }[] };
    return { error: r.isError === true, text: r.content.map((c) => c.text ?? "").join("\n") };
  };
  return { call, close: () => client.close() };
}

describe("an id written for a screen the batch opened, not on it: the batch stops at the new screen, as for any screen the agent has not seen", () => {
  test("okcode /nMM02, then set MARA-MATNR: stopped after the okcode, with the new screen and the closest ids, nothing typed", async () => {
    const { surface } = sapgui();
    const { call, close } = await serve(surface);
    const r = await call({ actions: [{ do: "okcode", value: "/nMM02" }, { do: "set", id: "MARA-MATNR", value: "M-01" }, { do: "key", key: "Enter" }] });
    expect(r.error).toBe(false);
    const head = r.text.split("\n")[0]!;
    expect(head).toStartWith('Ran 1 of 3 actions. Stopped: after action 1, the screen changed: it is now MM02, program SAPLMGMM, screen 60 ("Change Material (Initial Screen)"); action 2');
    expect(head).toContain('No control "MARA-MATNR" on this screen (closest: ctxtRMMG1-MATNR (Material))');
    expect(r.text).toContain("ctxtRMMG1-MATNR  field");
    expect(surface.acts().map((a) => a.do)).toEqual(["okcode"]);
    await close();
  });

  test("okcode, two ids of the new screen, then a wrong one: the stop names the okcode as the action that changed the screen, and says once that the last did not run", async () => {
    const { surface } = sapgui();
    const { call, close } = await serve(surface);
    const r = await call({ actions: [{ do: "okcode", value: "/nMM02" }, { do: "set", id: "ctxtRMMG1-MATNR", value: "M-01" }, { do: "set", id: "ctxtRMMG1-WERKS", value: "1000" }, { do: "set", id: "MARC-LGORT", value: "0001" }] });
    expect(r.error).toBe(false);
    const head = r.text.split("\n")[0]!;
    expect(head).toStartWith("Ran 3 of 4 actions. Stopped: after action 1, the screen changed: it is now MM02");
    expect(head).toContain('action 4: No control "MARC-LGORT" on this screen');
    expect(head.match(/did not run/g)?.length).toBe(1);
    expect(surface.acts().map((a) => a.do)).toEqual(["okcode", "set", "set"]);
    await close();
  });

  test("an unknown id on the screen the agent saw stays a failed call (the agent had the ids)", async () => {
    const { surface } = sapgui();
    const { call, close } = await serve(surface);
    await call({ actions: [{ do: "okcode", value: "/nMM02" }] });
    const r = await call({ actions: [{ do: "set", id: "ctxtRMMG1-MATNR", value: "M-01" }, { do: "set", id: "MARA-MATNR", value: "M-01" }] });
    expect(r.error).toBe(true);
    expect(r.text.split("\n")[0]).toStartWith('Ran 1 of 2 actions. Stopped: action 2 ({"do":"set","id":"MARA-MATNR","value":"M-01"}) could not run: No control "MARA-MATNR"');
    await close();
  });

  test("a refusal is never turned into a stop: a write on the new screen stays refused under writes off", async () => {
    const { surface, s } = sapgui();
    const { call, close } = await serve(surface);
    const r = await call({ actions: [{ do: "okcode", value: "/nMM02" }, { do: "key", key: 11 }] });
    expect(r.text.split("\n")[0]).not.toContain("the screen changed: it is now");
    expect(surface.acts().map((a) => a.do)).toEqual(["okcode"]);
    expect(s.info.transaction).toBe("MM02");
    await close();
  });
});

