/**
 * The MCP server on a fake surface: one normalised action for the guard and the surface, the command field, the
 * transaction and systems a session may be in, the write setting said in the first answer, what an action's answer
 * holds (status line, SDK line, the screen after a failure), the side panel's activity, a headless SAP window, and the
 * record tools listed on request. Sessions are in sessions.test.ts, the views in views.test.ts.
 */
import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { headlessLogon } from "../../src/surfaces/browser/chrome.js";
import { CONFIRM_REMOVED, policyFromEnv } from "../../src/guard/guard.js";
import { ActionError, type Action, type Assessment } from "../../src/core/types.js";
import { LOGON_REFUSAL } from "../../src/guard/words.js";
import { Ledger } from "../../src/act/ledger.js";
import { WHOLE_SCREEN } from "../../src/view/views.js";
import { recordToolsOn } from "../../src/mcp/record-tools.js";
import { createServer, labelOn, statusTop, withStatus } from "../../src/mcp/server.js";
import { FakeSurface } from "../helpers/fakes.js";
import { recordToolsOff } from "../../src/mcp/schema.js";
import { agentName } from "../../src/mcp/options.js";
import { UNCHANGED } from "../../src/mcp/look-tools.js";

/** Save (key 11) commits; everything else navigates. */
const assess = (a: Action): Assessment => (a.do === "key" && a.key === 11 ? { risk: "commit", reason: "key 11: Save" } : { risk: "navigate", reason: a.do });

/** `canAsk`: the client supports MCP elicitation; the server must still never ask (`asked` counts it). */
/** `recordTools`: list sap_record, sap_replay and sap_history; default: what SAP_RECORD_TOOLS says (off in tests). */
async function setup(env: Record<string, string> = {}, canAsk = false, recordTools?: boolean, sayWrites?: boolean) {
  const surface = new FakeSurface("webgui");
  const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off", ...env }), surfaces: [surface], pollMs: 5, ...(recordTools === undefined ? {} : { recordTools }), ...(sayWrites === undefined ? {} : { sayWrites }) });
  const client = new Client({ name: "test", version: "0" }, { capabilities: canAsk ? { elicitation: { form: {} } } : {} });
  const asked: unknown[] = [];
  if (canAsk)
    client.setRequestHandler(ElicitRequestSchema, async (request) => {
      asked.push(request.params);
      return { action: "accept" as const };
    });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { type: string; text?: string }[] };
    return { error: r.isError === true, text: r.content.map((c) => c.text ?? `<${c.type}>`).join("\n") };
  };
  return { surface, client, call, asked };
}

describe("one normalised action for assess and act", () => {
  test('{"do":"key","value":11} is Save to the guard, not "no key"', async () => {
    const { surface, call } = await setup();
    surface.add({ id: "chrome:1", system: "ABA", client: "800", transaction: "VA02" }, { assess });
    const r = await call("sap_act", { action: { do: "key", value: 11 } });
    expect(r.error).toBe(true);
    expect(r.text).toContain("writes are off");
    expect(surface.acts()).toEqual([]);
    // What assess saw is the normalised shape, after the look at the screen it is judged on.
    expect(surface.log.slice(0, 2)).toEqual([{ op: "look" }, { op: "assess", action: { do: "key", key: 11 } }]);
  });
  test("assess and act receive the very same object", async () => {
    const { surface, call } = await setup();
    surface.add({ id: "chrome:1", system: "ABA" }, { assess });
    await call("sap_act", { action: { do: " SET ", id: "ctxtA\n", value: "OR\r\n" } });
    // First the look at the screen the action is judged on; then, right before the act, the look that checks it is still that screen.
    const [look, a, again, b] = surface.log;
    expect(look?.op).toBe("look");
    expect(a?.op).toBe("assess");
    expect(again?.op).toBe("look");
    expect(b?.op).toBe("act");
    expect(a?.action).toBe(b?.action as Action);
    expect(b?.action).toEqual({ do: "set", id: "ctxtA", value: "OR" });
  });
  test("an unknown do or key never reaches a surface", async () => {
    const { surface, call } = await setup({ SAP_WRITE: "on" });
    surface.add({ id: "chrome:1", system: "ABA" });
    for (const action of [{ do: "eval", id: "x" }, { do: "key", key: "frobnicate" }, { do: "key", key: 250 }, { do: "set", id: "x", value: { a: 1 } }]) {
      const r = await call("sap_act", { action });
      expect([action, r.error]).toEqual([action, true]);
    }
    expect(surface.log).toEqual([]);
  });
});

test.each(["field is a password field: this server never types a password. Type it yourself.", "This server never logs on; log on yourself, then ask again"])(
  "a driver refusal during act leaves credential input out of the session history: %s",
  async refusal => {
    const { surface, call } = await setup({}, false, true);
    const session = surface.add({ id: "chrome:1", transaction: "VA03" });
    await call("sap_act", { do: "key", key: "Enter" });
    session.failAct = new Error(refusal);
    const result = await call("sap_act", { do: "set", id: "field", value: "private-fixture" });
    expect(result.error).toBe(true);
    expect(result.text).toContain(refusal);
    const history = await call("sap_history", { includeSdk: true });
    expect(history.text).not.toContain("private-fixture");
    expect(JSON.parse(history.text).entries).toHaveLength(1);
  },
);

describe("the command field", () => {
  test("typing into it is refused on any surface, before the surface is asked", async () => {
    const { surface, call } = await setup({ SAP_WRITE: "on", SAP_BLOCK_TCODES: "SE38" });
    surface.add({ id: "chrome:1", system: "ABA" });
    for (const action of [
      { do: "set", id: "wnd[0]/tbar[0]/okcd", value: "SE38" },
      { do: "focus", id: "#ToolbarOkCode" },
      { do: "dblclick", id: "tbar[0]/okcd" },
    ]) {
      const r = await call("sap_act", { action });
      expect(r.error).toBe(true);
      expect(r.text).toContain('{"do":"okcode"');
    }
    expect(surface.log).toEqual([]);
  });
  test("set with a command (/n, /o, /*) is that okcode, judged as one: the lists refuse a blocked transaction", async () => {
    const { surface, call } = await setup({ SAP_WRITE: "on", SAP_BLOCK_TCODES: "SE38" });
    surface.add({ id: "chrome:1", system: "ABA" });
    for (const value of ["/nSE38", "/oSE38", "/*SE38"]) {
      const r = await call("sap_act", { action: { do: "set", id: "okcd", value } });
      expect([value, r.error, r.text.includes("SE38 is blocked")]).toEqual([value, true, true]);
    }
    // Judged, never acted on.
    expect(surface.log.filter((e) => (e as { op: string }).op === "act")).toEqual([]);
  });
});

describe("the transaction a session is in", () => {
  test.each(["single", "batch"])("a %s action landing in a blocked transaction is reported, left with /n and excluded from drafts", async mode => {
    const { surface, call } = await setup({ SAP_BLOCK_TCODES: "SE38" }, false, true);
    surface.add(
      { id: "chrome:1", system: "ABA", transaction: "SESSION_MANAGER" },
      {
        onAct: (a, s) => {
          // A favourite in the menu tree opens SE38; /n goes back to the menu.
          if (a.do === "tree") s.info = { ...s.info, transaction: "SE38" };
          if (a.do === "okcode" && a.value === "/n") s.info = { ...s.info, transaction: "SESSION_MANAGER" };
        },
      },
    );
    const action = { do: "tree", id: "shell", node: "F00004", how: "double" };
    const r = await call("sap_act", mode === "single" ? { action } : { actions: [action, { do: "key", key: 0 }] });
    expect(r.error).toBe(true);
    expect(r.text).toContain("transaction SE38 is blocked (SAP_BLOCK_TCODES)");
    expect(r.text).toContain("left it with /n");
    expect(surface.acts()).toEqual([
      { do: "tree", id: "shell", node: "F00004", how: "double" },
      { do: "okcode", value: "/n" },
    ]);
    expect(r.text).toContain("SCREEN SESSION_MANAGER");
    const history = await call("sap_history", { session: "chrome:1" });
    expect(JSON.parse(history.text).entries).toEqual([{ action, outcome: { error: expect.stringContaining("transaction SE38 is blocked") } }]);
    for (const selection of [{}, { lastSteps: 1 }]) {
      const draft = await call("sap_record", { op: "code", session: "chrome:1", ...selection });
      expect(draft.error).toBe(false);
      expect(draft.text).not.toContain("F00004");
    }
  });
  test("a session already in a blocked transaction takes only actions that leave it", async () => {
    const { surface, call } = await setup({ SAP_ALLOW_TCODES: "VA03" });
    surface.add(
      { id: "chrome:1", system: "ABA", transaction: "MM02" },
      {
        onAct: (a, s) => {
          if (a.do === "okcode") s.info = { ...s.info, transaction: String(a.value).replace(/^\/n/, "") || "SESSION_MANAGER" };
        },
      },
    );
    const refused = await call("sap_act", { action: { do: "set", id: "ctxtRMMG1-MATNR", value: "M-01" } });
    expect(refused.error).toBe(true);
    expect(refused.text).toContain("transaction MM02 is not in SAP_ALLOW_TCODES");
    expect(surface.log).toEqual([]);
    expect((await call("sap_act", { action: { do: "okcode", value: "/nMM03" } })).error).toBe(true);
    const ok = await call("sap_act", { action: { do: "okcode", value: "/nVA03" } });
    expect(ok.error).toBe(false);
    expect(ok.text).toContain("SCREEN VA03");
    // Now in VA03, ordinary actions run.
    expect((await call("sap_act", { action: { do: "set", id: "ctxtVBAK-VBELN", value: "4711" } })).error).toBe(false);
  });
  test("the start menu is not refused by an allow list", async () => {
    const { surface, call } = await setup({ SAP_ALLOW_TCODES: "VA03" });
    surface.add({ id: "chrome:1", system: "ABA", transaction: "SESSION_MANAGER" });
    expect((await call("sap_act", { action: { do: "key", key: 0 } })).error).toBe(false);
  });
});

describe("systems on every tool", () => {
  test("look, screenshot, use and act refuse a session that left the allowed systems", async () => {
    const { surface, call } = await setup({ SAP_ALLOW_SYSTEMS: "ABA/800" });
    const s = surface.add({ id: "chrome:1", system: "ABA", client: "800", title: "Sales" });
    expect((await call("sap_look")).text).toContain("SCREEN");
    s.info = { ...s.info, system: "PRD", client: "100" };
    surface.log.length = 0;
    for (const [tool, args] of [
      ["sap_look", {}],
      ["sap_screenshot", {}],
      ["sap_use", { session: "chrome:1" }],
      ["sap_act", { action: { do: "key", key: 0 } }],
    ] as const) {
      const r = await call(tool, args);
      expect([tool, r.error]).toEqual([tool, true]);
      expect(r.text).toContain("outside SAP_ALLOW_SYSTEMS");
    }
    expect(surface.log).toEqual([]);
  });
});

describe("SAP_WRITE=confirm, a removed mode: read as off", () => {
  const env = { SAP_WRITE: "confirm" };
  test("a write is refused, nothing runs, and the answer says confirm was removed and how to allow writes", async () => {
    const { surface, call } = await setup(env);
    surface.add({ id: "chrome:1", system: "ABA", client: "800", transaction: "VA02", title: "Change Order 4711" }, { assess });
    const r = await call("sap_act", { action: { do: "key", value: 11 } });
    expect(r.error).toBe(true);
    expect(r.text).toContain("Refused: this action may write to SAP (key 11: Save) and writes are off");
    expect(r.text).toContain(CONFIRM_REMOVED);
    expect(surface.acts()).toEqual([]);
  });
  test("what does not write still runs", async () => {
    const { surface, call } = await setup(env);
    surface.add({ id: "chrome:1", system: "ABA" }, { assess });
    expect((await call("sap_act", { action: { do: "key", key: 0 } })).error).toBe(false);
    expect(surface.acts()).toEqual([{ do: "key", key: 0 }]);
  });
  test("the first answer says it once, in place of the WRITES line; off and on have no NOTE", async () => {
    const { surface, call } = await setup(env);
    surface.add({ id: "chrome:1", system: "ABA" }, { assess });
    const first = await call("sap_look");
    expect(first.text).toStartWith(`NOTE: ${CONFIRM_REMOVED}`);
    expect(first.text).not.toContain("WRITES ");
    expect((await call("sap_look")).text).not.toContain("NOTE:");
    for (const write of ["off", "on", ""]) {
      const other = await setup({ SAP_WRITE: write });
      other.surface.add({ id: "chrome:1", system: "ABA" }, { assess });
      expect((await other.call("sap_look")).text).not.toContain("NOTE:");
    }
  });
  test("the server never asks the client (no MCP elicitation), in any mode", async () => {
    for (const write of ["off", "confirm", "on", ""]) {
      const { surface, call, client, asked } = await setup({ SAP_WRITE: write }, true);
      surface.add({ id: "chrome:1", system: "ABA", transaction: "VA02" }, { assess });
      await call("sap_act", { action: { do: "key", key: 11 } });
      await call("sap_act", { actions: [{ do: "set", id: "a", value: "1" }, { do: "key", key: 11 }] });
      expect(asked).toEqual([]);
      expect((await client.listTools()).tools.some((t) => t.name === "sap_confirm")).toBe(false);
      // Off or confirm (read as off): no Save reached SAP. On: both ran.
      expect(surface.acts().filter((a) => a.do === "key").length).toBe(write === "on" || write === "" ? 2 : 0);
    }
  });
});

describe("the first answer states the write setting (SAP-165)", () => {
  const ON = "WRITES on (SAP_WRITE=on): actions that may save, post or delete run.";
  const OFF = "WRITES off (SAP_WRITE=off): actions that may save, post or delete are refused; the user saves.";
  for (const [write, line] of [["on", ON], ["", ON], ["off", OFF]] as const)
    test(`SAP_WRITE=${write || "(unset: on)"}: the first answer starts with it, the next ones do not`, async () => {
      const { surface, call } = await setup({ SAP_WRITE: write }, false, undefined, true);
      surface.add({ id: "chrome:1", system: "ABA" }, { assess });
      const first = await call("sap_look");
      expect(first.text.split("\n")[0]).toBe(line);
      expect((await call("sap_look")).text).not.toContain("WRITES ");
      expect((await call("sap_act", { action: { do: "key", key: 0 } })).text).not.toContain("WRITES ");
    });
  test("sap_sessions, when it comes first, says it; an error answer does not use it up", async () => {
    const { surface, call } = await setup({ SAP_WRITE: "on" }, false, undefined, true);
    const none = await call("sap_act", { session: "nope", action: { do: "key", key: 0 } });
    expect(none.error).toBe(true);
    expect(none.text).not.toContain("WRITES ");
    surface.add({ id: "chrome:1", system: "ABA" }, { assess });
    expect((await call("sap_sessions")).text.split("\n")[0]).toBe(ON);
    expect((await call("sap_look")).text).not.toContain("WRITES ");
  });
  test("a server made in code without sayWrites answers as before", async () => {
    const { surface, call } = await setup({ SAP_WRITE: "on" });
    surface.add({ id: "chrome:1", system: "ABA" }, { assess });
    expect((await call("sap_look")).text).not.toContain("WRITES ");
  });
  test("writes off: the first answer says off, a read runs, and Save next to it is still refused", async () => {
    const { surface, call } = await setup({ SAP_WRITE: "off" }, false, undefined, true);
    surface.add({ id: "chrome:1", system: "ABA", transaction: "VA02" }, { assess });
    const read = await call("sap_act", { action: { do: "key", key: 0 } });
    expect(read.error).toBe(false);
    expect(read.text.split("\n")[0]).toBe(OFF);
    const save = await call("sap_act", { action: { do: "key", key: 11 } });
    expect(save.error).toBe(true);
    expect(save.text).toContain("writes are off");
    expect(surface.acts()).toEqual([{ do: "key", key: 0 }]);
  });
});

describe("the first answer names the SAP GUI method when it is the network reader (SAP-168)", () => {
  /** A server on one SAP GUI surface, read by `method` (undefined: scripting), as stdio starts it (sayWrites). */
  const gui = async (write: string, method?: string) => {
    const surface = new FakeSurface("sapgui", method);
    const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: write }), surfaces: [surface], pollMs: 5, sayWrites: true });
    const client = new Client({ name: "test", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { type: string; text?: string }[] };
      return { error: r.isError === true, text: r.content.map((c) => c.text ?? "").join("\n") };
    };
    surface.add({ id: "sapgui:1", system: "ABA", transaction: "VA02" }, { assess });
    return { surface, call };
  };
  test("diag, writes off: the second line says which rules do not hold; Save is still refused", async () => {
    const { surface, call } = await gui("off", "diag");
    const first = (await call("sap_look")).text.split("\n");
    expect(first[1]).toBe("SAP GUI is read by the network reader (SAP_GUI_METHOD=diag, experimental): Execute on a report whose selection screen says it updates is not refused there, and a screen in change mode has no MODE line.");
    expect((await call("sap_look")).text).not.toContain("network reader");
    const save = await call("sap_act", { action: { do: "key", key: 11 } });
    expect(save.error).toBe(true);
    expect(surface.acts()).toEqual([]);
  });
  test("diag, writes on: only the MODE line is named", async () => {
    const { call } = await gui("on", "diag");
    expect((await call("sap_look")).text.split("\n")[1]).toBe("SAP GUI is read by the network reader (SAP_GUI_METHOD=diag, experimental): a screen in change mode has no MODE line.");
  });
  test("SAP GUI scripting, the default: no such line", async () => {
    const { call } = await gui("off");
    expect((await call("sap_look")).text).not.toContain("network reader");
  });
});

describe("the tools and the instructions say the write setting the server runs with", () => {
  for (const [write, says, toolRule, destructive] of [
    ["off", "is refused: the user has set writing off", "Actions that may write are refused.", false],
    ["confirm", "is refused: the user has set writing off", "Actions that may write are refused.", false],
    ["on", "runs: writing is on", "Actions that may write run.", true],
    ["", "runs: writing is on", "Actions that may write run.", true],
  ] as const)
    test(`SAP_WRITE=${write || "(unset: on)"}`, async () => {
      const { client } = await setup({ SAP_WRITE: write });
      const act = (await client.listTools()).tools.find((t) => t.name === "sap_act");
      expect(act?.description).toContain(toolRule);
      expect(act?.annotations?.destructiveHint).toBe(destructive);
      expect(client.getInstructions()).toContain(says);
    });
});

describe("fields of a batch step on a single action (review, 2026-11-24; M5, 2026-12-22)", () => {
  test('"unseen" is refused, with the batch form, and nothing runs', async () => {
    const { surface, call } = await setup();
    surface.add({ id: "chrome:1", system: "ABA" });
    const r = await call("sap_act", { action: { do: "key", key: 0, unseen: true } });
    expect(r.error).toBe(true);
    expect(r.text).toContain('"unseen" belongs to a step of "actions"');
    expect(surface.acts()).toEqual([]);
  });
  test('"expect" runs the action as a one-step batch, in the older shape too', async () => {
    const { surface, call } = await setup();
    surface.add({ id: "chrome:1", system: "ABA" });
    const r = await call("sap_act", { action: { do: "key", key: 0, expect: { screen: "*" } } });
    expect(r.error).toBe(false);
    expect(r.text).toContain("Ran 1 action.");
    expect(surface.acts().map((a) => a.do)).toEqual(["key"]);
  });
});

describe("progress and cancellation of a batch (agent-practice review, 2026-11-24)", () => {
  test("each action that ran is a progress notification when the client asks for them", async () => {
    const { surface, client } = await setup();
    surface.add({ id: "chrome:1", system: "ABA" });
    const seen: { progress: number; total?: number | undefined }[] = [];
    await client.callTool(
      { name: "sap_act", arguments: { actions: [{ do: "set", id: "a", value: "1" }, { do: "set", id: "b", value: "2" }] } },
      undefined,
      { onprogress: (p) => void seen.push({ progress: p.progress, total: p.total }) },
    );
    expect(seen).toEqual([
      { progress: 1, total: 2 },
      { progress: 2, total: 2 },
    ]);
  });
  test("a cancelled call runs no action after the one running", async () => {
    const { surface, client } = await setup();
    surface.add({ id: "chrome:1", system: "ABA" }, { actMs: 80 });
    const stop = new AbortController();
    const call = client
      .callTool({ name: "sap_act", arguments: { actions: [{ do: "set", id: "a", value: "1" }, { do: "set", id: "b", value: "2" }, { do: "set", id: "c", value: "3" }] } }, undefined, { signal: stop.signal })
      .catch(() => undefined);
    await new Promise((r) => setTimeout(r, 30));
    stop.abort();
    await call;
    await new Promise((r) => setTimeout(r, 200));
    expect(surface.acts().map((a) => a.id)).toEqual(["a"]);
  });
});

describe("the answer to an action", () => {
  test("an error in the status bar is said again when it did not change", () => {
    const view = "TRANSACTION VA03  PROGRAM SAPMV45A  SCREEN 102\nsbar  status  E: SD document 99999999 is not in the database";
    expect(withStatus("NO CHANGE on the screen (36 lines, exactly as in your last view).", view)).toBe(
      "NO CHANGE on the screen (36 lines, exactly as in your last view).\n= sbar  status  E: SD document 99999999 is not in the database",
    );
    expect(withStatus(`+ ${view.split("\n")[1]}`, view)).toBe(`+ ${view.split("\n")[1]}`);
    expect(withStatus("NO CHANGE", "x\nsbar  status  S: Order saved")).toBe("NO CHANGE");
  });

  test("after a step sent to SAP, its status message is said even when it is the same as before (SAP-156)", () => {
    const view = "TRANSACTION SE16  PROGRAM /1BCDWB/DBT030  SCREEN 1000\nsbar  status  S: No table entries found for specified key";
    expect(withStatus("NO CHANGE on the screen.", view, true)).toBe("NO CHANGE on the screen.\n= sbar  status  S: No table entries found for specified key");
    expect(withStatus("NO CHANGE on the screen.", view, false)).toBe("NO CHANGE on the screen.");
    // Said once: a diff that has the line already.
    expect(withStatus("~ sbar  status  S: No table entries found for specified key", view, true)).toBe("~ sbar  status  S: No table entries found for specified key");
  });

  /** SE16's selection screen, after an F8 that found nothing (field test 2026-12-16, ecc-gl-140000). */
  function se16(konts: string, konth: string): string {
    const fields = Array.from({ length: 20 }, (_, i) => `txtI${i + 10}-LOW  field  F${i} = ""  (edit)`);
    return ["TRANSACTION SE16  PROGRAM /1BCDWB/DBT030  SCREEN 1000", ...fields, `ctxtI6-LOW  field  KONTS = "${konts}"  (edit)  (f4)`, `ctxtI7-LOW  field  KONTH = "${konth}"  (edit)  (f4)`, "sbar  status  S: No table entries found for specified key"].join("\n");
  }

  test("F8 that brings the same message again: the answer says it (SAP-156)", async () => {
    const { surface, call } = await setup();
    const s = surface.add({ id: "chrome:1", system: "ABA" }, { view: se16("140000", "") });
    await call("sap_look");
    s.onAct = (a, x) => {
      if (a.do === "set") x.view = se16("", "140000");
    };
    const r = await call("sap_act", { actions: [{ do: "set", id: "ctxtI6-LOW", value: "" }, { do: "set", id: "ctxtI7-LOW", value: "140000" }, { do: "key", key: "F8" }] });
    expect(r.text).toContain("CHANGED 2 of");
    expect(r.text).toContain("= sbar  status  S: No table entries found for specified key");
    // One action on its own, likewise.
    const one = await call("sap_act", { action: { do: "key", key: "F8" } });
    expect(one.text).toContain("NO CHANGE");
    expect(one.text).toContain("= sbar  status  S: No table entries found for specified key");
  });

  test("a set alone sends nothing to SAP: a success message that did not change is left out (SAP-156)", async () => {
    const { surface, call } = await setup();
    const s = surface.add({ id: "chrome:1", system: "ABA" }, { view: se16("140000", "") });
    await call("sap_look");
    s.onAct = (_a, x) => {
      x.view = se16("", "");
    };
    const r = await call("sap_act", { action: { do: "set", id: "ctxtI6-LOW", value: "" } });
    expect(r.text).toContain("CHANGED 1 of");
    expect(r.text).not.toContain("No table entries");
  });

  test("a second Enter on the same error still names the error", async () => {
    const { surface, call } = await setup();
    surface.add({ id: "chrome:1", system: "ABA" }, { view: "TRANSACTION VA03  PROGRAM SAPMV45A  SCREEN 102\nctxtVBAK-VBELN  field  Order = \"9\"\nsbar  status  E: SD document 9 is not in the database" });
    await call("sap_look");
    const r = await call("sap_act", { action: { do: "key", key: 0 } });
    expect(r.text).toContain("NO CHANGE");
    expect(r.text).toContain("= sbar  status  E: SD document 9 is not in the database");
  });

  test("a warning or an error of the status bar is the second line of the answer, with what to do", async () => {
    const fields = Array.from({ length: 12 }, (_, i) => `ctxtZ-F${i}  field  F${i} = "v"  (edit)`);
    const before = ["TRANSACTION VA02  PROGRAM SAPMV45A  SCREEN 4001", ...fields].join("\n");
    const { surface, call } = await setup();
    const s = surface.add({ id: "chrome:1", system: "ABA" }, { view: before });
    await call("sap_look");
    s.view = [...before.replace(/\(edit\)/g, "(read-only)").split("\n"), "sbar  status  W: The default date is not copied into existing schedule lines"].join("\n");
    const lines = (await call("sap_act", { action: { do: "key", key: 0 } })).text.split("\n");
    expect(lines[1]).toBe("STATUS W: The default date is not copied into existing schedule lines  (warning: Enter accepts it and goes on; another warning may follow, and each takes its own Enter. SAP may keep the fields closed until then, and fills nothing in before)");
    expect(lines[2]).toBe("");
    // The fields the warning closed are one line, not twelve.
    expect(lines.length).toBeLessThan(8);
    expect(lines.join("\n")).toContain("~ 12 fields closed for input");
  });

  test("statusTop: nothing for a success message, or when the status line is already at the top of the answer", () => {
    const view = "TRANSACTION VA03  PROGRAM SAPMV45A  SCREEN 102\nsbar  status  E: SD document 9 is not in the database";
    expect(statusTop("NO CHANGE on the screen.\n= sbar  status  E: SD document 9 is not in the database", view)).toBeUndefined();
    expect(statusTop(view.replace("E: ", "S: "), view.replace("E: ", "S: "))).toBeUndefined();
    // The whole-screen line of an action's answer does not push the status line out of the top.
    expect(statusTop(`${WHOLE_SCREEN}\n${view}`, view)).toBeUndefined();
    expect(statusTop(`${view.split("\n")[0]}\na\n${view.split("\n")[1]}`, view)).toBe(
      "STATUS E: SD document 9 is not in the database  (error: correct the input it names, then Enter)",
    );
  });

  test('"timing": true adds where the time went, and is not part of the action', async () => {
    const { surface, call } = await setup();
    surface.add({ id: "chrome:1", system: "ABA" }, { timing: "812 ms: sap 600, start 40, settle 150, wake 12, other 10 (1 request)" });
    const r = await call("sap_act", { action: { do: "key", key: 0, timing: true } });
    expect(r.text).toMatch(/\(timing: \d+ ms in the server: judge \d+, act \d+, answer \d+; the action 812 ms: sap 600, start 40/);
    expect(surface.acts()).toEqual([{ do: "key", key: 0 }]);
    expect((await call("sap_act", { action: { do: "key", key: 0 } })).text).not.toContain("timing");
  });
});

describe("the SDK line in the answer", () => {
  /** The note block: the lines before the first empty one. */
  const noteOf = (text: string) => text.split("\n\n")[0]?.split("\n") ?? [];

  test("with SAP_CODE=on, an action that ran ends its note with the line that repeats it; a refusal has none", async () => {
    const was = process.env.SAP_CODE;
    process.env.SAP_CODE = "on";
    const { surface, call } = await setup({ SAP_WRITE: "on" }).finally(() => {
      if (was === undefined) delete process.env.SAP_CODE;
      else process.env.SAP_CODE = was;
    });
    surface.add({ id: "chrome:1", system: "ABA", client: "800", transaction: "VA02" }, { assess });
    const set = await call("sap_act", { action: { do: "set", id: "VBAK-VBELN", value: "4711" } });
    expect(noteOf(set.text).at(-1)).toBe('code: await sap.set("VBAK-VBELN", "4711");');
    const done = await call("sap_act", { action: { do: "key", key: 11 } });
    expect(noteOf(done.text).at(-1)).toBe("code: await sap.key(11);");
    // Refused (writes off): no line.
    const no = await setup({ SAP_WRITE: "off" });
    no.surface.add({ id: "chrome:1", system: "ABA", client: "800", transaction: "VA02" }, { assess });
    expect((await no.call("sap_act", { action: { do: "key", key: 11 } })).text).not.toContain("code:");
    const refused = await call("sap_act", { action: { do: "set", id: "okcd", value: "SE38" } });
    expect(refused.error).toBe(true);
    expect(refused.text).not.toContain("code:");
    // Its cost: one short line, about a dozen tokens (some 4 characters a token).
    for (const line of [noteOf(set.text).at(-1) as string, noteOf(done.text).at(-1) as string]) expect(line.length / 4).toBeLessThan(13);
  });

  test("SAP_CODE=off leaves it out", async () => {
    const was = process.env.SAP_CODE;
    process.env.SAP_CODE = "off";
    try {
      const { surface, call } = await setup();
      surface.add({ id: "chrome:1", system: "ABA" }, {});
      expect((await call("sap_act", { action: { do: "key", key: 0 } })).text).not.toContain("code:");
    } finally {
      if (was === undefined) delete process.env.SAP_CODE;
      else process.env.SAP_CODE = was;
    }
  });

  test('sap_record {"op":"code"} with no recording on: a draft of the actions that ran on the session, the last 200', async () => {
    const { surface, call } = await setup({}, false, true);
    surface.add({ id: "chrome:1", system: "ABA" }, { assess });
    expect((await call("sap_record", { op: "code" })).text).toContain("no action ran");
    await call("sap_act", { action: { do: "okcode", value: "/nVA03" } });
    // Refused (writes off): not in the draft.
    await call("sap_act", { action: { do: "key", key: 11 } });
    for (let i = 0; i < 205; i++) await call("sap_act", { action: { do: "set", id: "F", value: String(i) } });
    const draft = (await call("sap_record", { op: "code" })).text;
    expect(draft).toStartWith('import { expect, test } from "sap-ui-automation/test";\n\ntest("draft", async ({ sap }) => {\n  await sap.set("F", "5");');
    expect(draft).not.toContain("sap.key(11)");
    const tail = (await call("sap_record", { op: "code", session: "chrome:1", lastSteps: 2 })).text;
    expect(tail.split("\n").filter(line => line.includes("await sap."))).toEqual([
      '  await sap.set("F", "203");', '  await sap.set("F", "204");',
    ]);
    expect(draft.split("\n").filter((l) => l.includes("await sap.")).length).toBe(200);
    expect(draft).toEndWith('  await sap.set("F", "204");\n});\n');
  });
});

describe("a key named Save is Save to the guard (Astra's review, 2026-11-23)", () => {
  test("with writing off it is refused before any surface is asked", async () => {
    const { surface, call } = await setup({ SAP_WRITE: "off" });
    surface.add({ id: "chrome:1", system: "ABA", client: "800", transaction: "VA02" }, { assess });
    const r = await call("sap_act", { action: { do: "key", key: "Save" } });
    expect(r.error).toBe(true);
    expect(r.text).toContain("writes are off");
    expect(surface.acts()).toEqual([]);
    expect(surface.log.slice(0, 2)).toEqual([{ op: "look" }, { op: "assess", action: { do: "key", key: 11 } }]);
  });
});

describe("a sap_look right after sap_act", () => {
  // Three lines: a diff longer than 60% of the view goes out as the view, and NO CHANGE's line is ~60 characters.
  const VIEW = 'TRANSACTION VA03  PROGRAM SAPMV45A  SCREEN 102\nctxtVBAK-VBELN  field  Order = ""  (edit)\nbtn[8]  button  Execute   (F8)';
  test("on the same screen says so first, once, and gives the whole view in the same answer", async () => {
    const { surface, call } = await setup();
    surface.add({ id: "chrome:1", system: "ABA", transaction: "VA03" }, { view: VIEW });
    await call("sap_act", { do: "set", id: "ctxtVBAK-VBELN", value: "1" });
    const first = (await call("sap_look")).text;
    expect(first).toStartWith(`${UNCHANGED}\nTRANSACTION VA03`);
    expect(first).toContain("ctxtVBAK-VBELN");
    const again = (await call("sap_look")).text;
    expect(again).not.toContain(UNCHANGED);
    expect(again).toContain("SCREEN 102");
    // A batch's answer counts the same. A look that asks only for the changes gets the changes: none (live 2026-11-23, #56).
    await call("sap_act", { actions: [{ do: "set", id: "ctxtVBAK-VBELN", value: "2" }] });
    const d = (await call("sap_look", { diff: true })).text;
    expect(d).toStartWith("NO CHANGE");
    expect(d).not.toContain("SCREEN 102");
  });
  test("a screen that changed since, or a look that asks for more, gets the screen", async () => {
    const { surface, call } = await setup();
    const s = surface.add({ id: "chrome:1", system: "ABA", transaction: "VA03" }, { view: VIEW });
    await call("sap_act", { do: "set", id: "ctxtVBAK-VBELN", value: "1" });
    s.view = VIEW.replace('""', '"1"');
    expect((await call("sap_look")).text).toContain('Order = "1"');
    await call("sap_act", { do: "set", id: "ctxtVBAK-VBELN", value: "1" });
    expect((await call("sap_look", { full: true })).text).toStartWith("FULL");
    await call("sap_act", { do: "set", id: "ctxtVBAK-VBELN", value: "1" });
    expect((await call("sap_look", { id: "ctxtVBAK-VBELN" })).text).not.toContain(UNCHANGED);
  });
  test("an act that failed leaves nothing to compare with", async () => {
    const { surface, call } = await setup();
    surface.add({ id: "chrome:1", system: "ABA", transaction: "VA03" }, { view: VIEW });
    await call("sap_look");
    expect((await call("sap_act", { do: "eval", id: "x" })).error).toBe(true);
    expect((await call("sap_look")).text).toContain("SCREEN 102");
  });
});

describe("sap_act without an action to run", () => {
  test('"actions":[] answers with the screen, not an error', async () => {
    const { surface, call } = await setup();
    surface.add({ id: "chrome:1", system: "ABA", transaction: "VA03" });
    const r = await call("sap_act", { actions: [] });
    expect(r.error).toBe(false);
    expect(r.text).toBe('No actions sent ("actions" is empty): this is the screen.\n\nSCREEN VA03');
    expect(surface.acts()).toEqual([]);
  });
  test('{"do":"look"} alone, or only looks in "actions", is the screen', async () => {
    const { surface, call } = await setup();
    surface.add({ id: "chrome:1", system: "ABA", transaction: "VA03" });
    const one = await call("sap_act", { do: "look" });
    expect(one.error).toBe(false);
    expect(one.text).toBe("look is not an action: this is the screen.\n\nSCREEN VA03");
    const only = await call("sap_act", { actions: [{ do: "look" }] });
    expect(only.text).toBe("No action to run: this is the screen.\n\nSCREEN VA03");
    expect(surface.acts()).toEqual([]);
  });
  test('{"do":"look"} in "actions" is the screen after the step before it, not an "Invalid option"', async () => {
    const { surface, call } = await setup();
    surface.add({ id: "chrome:1", system: "ABA", transaction: "VA03" });
    const r = await call("sap_act", { actions: [{ do: "set", id: "ctxtA", value: "1" }, { do: "look" }, { do: "set", id: "ctxtB", value: "2" }] });
    expect(r.error).toBe(false);
    expect(r.text.split("\n")[0]).toBe("Ran 2 actions.");
    expect(r.text).toContain("--- the screen after action 1");
    expect(r.text).toContain("3. did set");
    expect(surface.acts().map((a) => a.id)).toEqual(["ctxtA", "ctxtB"]);
  });
});

describe("a failed action says where the session is, compared with the screen as the driver reads it", () => {
  // DIAG's menu, keys and toolbar are long: an act's answer that comes whole says the screen below's as listed before.
  const base = [
    "TRANSACTION VA03  PROGRAM SAPMV45A  SCREEN 4001  SYSTEM XYZ (100)  USER TESTER  MODE 0",
    'WINDOW 0  "Display Order 4711: Overview"  area 26x185',
    'menu: Sales document | Edit | Goto | Extras | Environment | System | Help  (every entry: sap_look with id "mbar")',
    "keys: Item (F2) | Back (F3) | Display material (F8) | Select (F9) | Cancel (F12) | Exit (Shift+F3) | Header (Shift+F4)",
    'r0  Order  VBAK-VBELN@17="4711"',
  ].join("\n");
  const popup = `${base}\nWINDOW 1 popup  "Partners"  SAPLV09A 0100  at r6 c25  area 12x80\nr0  SPOP-TEXTLINE1@6="Partners"`;
  test("after sap_look full the next answer gives the columns, menu and keys whole: the agent holds the full view", async () => {
    const { surface, call } = await setup();
    const grid = `r3  grid CONTAINER (shell 7)  3 rows, 30 columns: ${Array.from({ length: 30 }, (_, i) => `F${i}=Title ${i}`).join(" | ")}`;
    const view = `${base}\n${grid}\n  row 0: a | b`;
    surface.add({ id: "chrome:1", system: "XYZ", transaction: "VA03" }, { view, onAct: (_a, x) => (x.view = `${view}\nWINDOW 1 popup  "Partners"  SAPLV09A 0100  at r6 c25  area 12x80\nr0  SPOP-TEXTLINE1@6="Partners"`) });
    await call("sap_look");
    expect((await call("sap_look", { full: true })).text).toStartWith("FULL ");
    const opened = (await call("sap_act", { action: { do: "key", key: 0 } })).text;
    expect(opened).toContain(grid);
    expect(opened).toContain(base.split("\n")[2] as string);
    expect(opened).not.toContain("as listed before");
  });
  test("the screen the agent was given, though its answer said the menu as listed before, is as last seen", async () => {
    const { surface, call } = await setup();
    const s = surface.add({ id: "chrome:1", system: "XYZ", transaction: "VA03" }, { view: base, onAct: (_a, x) => (x.view = popup) });
    await call("sap_look");
    const opened = await call("sap_act", { action: { do: "key", key: 0 } });
    expect(opened.text).toContain("menu: as listed before");
    s.failAct = new ActionError('No control "X" on this screen.');
    const r = await call("sap_act", { action: { do: "set", id: "X", value: "1" } });
    expect(r.error).toBe(true);
    expect(r.text.split("\n")).toEqual(['No control "X" on this screen.', `The screen is as you last saw it: ${base.split("\n")[0]}  WINDOW 1 popup  "Partners"  SAPLV09A 0100  at r6 c25  area 12x80`]);
  });
});

describe("the extension's side panel", () => {
  test("the agent's name, as people know it", () => {
    expect(agentName({ name: "codex-mcp-client" })).toBe("Codex");
    expect(agentName({ name: "claude-code" })).toBe("Claude Code");
    expect(agentName({ name: "claude-ai", title: "Claude" })).toBe("Claude");
    expect(agentName({ name: "cursor-vscode" })).toBe("Cursor");
    expect(agentName({ name: "my-agent" })).toBe("my-agent");
    expect(agentName(undefined)).toBe("Your agent");
  });

  test("a control's label, from the view the agent saw", () => {
    const view = 'wnd[0]/usr/ctxtVBAK-VBELN  field  Order = "4711"  (edit)\nwnd[0]/tbar[0]/btn[11]  button  Save (Ctrl+S)';
    expect(labelOn(view, "ctxtVBAK-VBELN")).toBe("Order");
    expect(labelOn(view, "wnd[0]/tbar[0]/btn[11]")).toBe("Save (Ctrl+S)");
    expect(labelOn(view, "btn[3]")).toBe("");
    expect(labelOn(undefined, "x")).toBe("");
    // A button or a tab of a line that holds several: its text before its id.
    const folded = "tbar[0]  toolbar  Back {btn[3]} (F3), Cancel {btn[12]} (F12)\ntabsHEAD  tabs  Sales {tabpT\\01} (selected), Shipping, Billing {tabpT\\02}";
    expect(labelOn(folded, "btn[12]")).toBe("Cancel");
    expect(labelOn(folded, "wnd[0]/tbar[0]/btn[3]")).toBe("Back");
    expect(labelOn(folded, "tabpT\\02")).toBe("Shipping, Billing");
    // A whole id names the toolbar and the window too: another toolbar's or a popup's button is not Back nor Cancel.
    expect(labelOn(folded, "wnd[0]/tbar[1]/btn[3]")).toBe("");
    expect(labelOn(folded, "tbar[1]/btn[3]")).toBe("");
    expect(labelOn(folded, "wnd[1]/tbar[0]/btn[12]")).toBe("");
    expect(labelOn(folded, "wnd[0]/usr/tabsHEAD/tabpT\\01")).toBe("Sales");
    const popup = `WINDOW wnd[0]  "Main"\n${folded}\nWINDOW wnd[1]  "Popup"\nwnd[1]/tbar[0]  toolbar  Continue {wnd[1]/tbar[0]/btn[0]} (Enter)`;
    expect(labelOn(popup, "wnd[1]/tbar[0]/btn[12]")).toBe("");
    expect(labelOn(popup, "wnd[0]/tbar[0]/btn[12]")).toBe("Cancel");
    expect(labelOn(popup, "wnd[1]/tbar[0]/btn[0]")).toBe("Continue");
  });

  test("the panel hears the agent's name and policy, then each step: ran or refused", async () => {
    for (const write of ["on", "off"] as const) {
      const panels: Record<string, unknown>[] = [];
      const steps: Record<string, unknown>[] = [];
      const surface = new FakeSurface("webgui");
      const systems = { list: async () => [], logon: async () => ({}) as never, panel: (p: Record<string, unknown>) => panels.push(p), activity: (e: Record<string, unknown>) => steps.push(e) };
      const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: write, SAP_BLOCK_TCODES: "SE38" }), surfaces: [surface], systems });
      const client = new Client({ name: "codex-mcp-client", version: "0" });
      const [a, b] = InMemoryTransport.createLinkedPair();
      await Promise.all([server.connect(a), client.connect(b)]);
      await new Promise((r) => setTimeout(r, 20));
      expect(panels.at(-1)).toMatchObject({ agent: "Codex", policy: { write, blocked: ["SE38"] } });
      surface.add({ id: "chrome:1", system: "ABA", client: "800", transaction: "VA02" }, { assess });
      await client.callTool({ name: "sap_act", arguments: { action: { do: "set", id: "ctxtA", value: "OR" } } });
      await client.callTool({ name: "sap_act", arguments: { action: { do: "key", key: 11 } } });
      expect(steps.map((s) => [s.state, s.do, s.value])).toEqual([
        ["ran", "set", "OR"],
        [write === "on" ? "ran" : "refused", "key", "11"],
      ]);
      expect(steps[0]).toMatchObject({ agent: "Codex", system: "ABA", client: "800", transaction: "VA02" });
    }
  });

  // The activity the panel shows is masked as the ledger masks it.
  test("the side panel's activity masks secrets as the ledger does, and shows a combo's key", async () => {
    const before = process.env.SAP_PASSWORD;
    process.env.SAP_PASSWORD = "Hunter2-synthetic";
    try {
      const steps: Record<string, unknown>[] = [];
      const surface = new FakeSurface("webgui");
      const systems = { list: async () => [], logon: async () => ({}) as never, panel: () => {}, activity: (e: Record<string, unknown>) => steps.push(e) };
      const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "on" }), surfaces: [surface], systems });
      const client = new Client({ name: "test", version: "0" });
      const [a, b] = InMemoryTransport.createLinkedPair();
      await Promise.all([server.connect(a), client.connect(b)]);
      surface.add({ id: "chrome:1", system: "ABA", client: "800", transaction: "SU3" }, { assess });
      const act = (action: Record<string, unknown>) => client.callTool({ name: "sap_act", arguments: { action } });
      await act({ do: "set", id: "txtZ_API_TOKEN", value: "tok-123456" });
      await act({ do: "set", id: "txtNOTE", value: "my Hunter2-synthetic here" });
      await act({ do: "combo", id: "cmbPRIO", key: "HIGH" });
      await act({ do: "set", id: "txtNAME", value: "Smith" });
      expect(steps.map((s) => [s.do, s.value])).toEqual([
        ["set", "***"],
        ["set", "my *** here"],
        ["combo", "HIGH"],
        ["set", "Smith"],
      ]);
    } finally {
      if (before === undefined) delete process.env.SAP_PASSWORD;
      else process.env.SAP_PASSWORD = before;
    }
  });

  test("the side panel hides a value the ledger learned is secret, wherever it is typed again", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sap-panel-ledger-"));
    try {
      const steps: Record<string, unknown>[] = [];
      const surface = new FakeSurface("webgui");
      const systems = { list: async () => [], logon: async () => ({}) as never, panel: () => {}, activity: (e: Record<string, unknown>) => steps.push(e) };
      const ledger = new Ledger(dir, "mcp", () => new Date("2026-12-09T10:00:00Z"), {});
      const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "on" }), surfaces: [surface], systems, ledger });
      const client = new Client({ name: "test", version: "0" });
      const [a, b] = InMemoryTransport.createLinkedPair();
      await Promise.all([server.connect(a), client.connect(b)]);
      surface.add({ id: "chrome:1", system: "ABA", client: "800", transaction: "SU3" }, { assess });
      const act = (action: Record<string, unknown>) => client.callTool({ name: "sap_act", arguments: { action } });
      await act({ do: "set", id: "txtZ_API_TOKEN", value: "tok-123456" });
      await act({ do: "set", id: "txtNOTE", value: "tok-123456" });
      expect(steps.map((s) => s.value)).toEqual(["***", "***"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("a headless SAP window (SAP_CHROME_HEADLESS, the Docker image): where the user logs on", () => {
  const NOTE = "The SAP window runs headless: when SAP shows its logon page, ask the user to open chrome://inspect";
  async function headless(logon: string | undefined) {
    const surface = new FakeSurface("webgui");
    const { server } = createServer({ policy: policyFromEnv({}), surfaces: [surface], logon });
    const client = new Client({ name: "test", version: "0" }, { capabilities: {} });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const sessions = async () => ((await client.callTool({ name: "sap_sessions", arguments: {} })) as { content: { text?: string }[] }).content.map((c) => c.text ?? "").join("\n");
    return { surface, client, sessions };
  }

  test("headlessLogon: the note names the port; without SAP_CHROME_INSPECT it says nobody can log on; a window that shows needs none", () => {
    expect(headlessLogon({ SAP_CHROME_HEADLESS: "on", SAP_CHROME_INSPECT: "0.0.0.0:9222" }, { container: true, network: () => undefined })).toContain(`${NOTE} in their own Chrome (edge://inspect in Edge), add localhost:9222`);
    expect(headlessLogon({ SAP_CHROME_HEADLESS: "on", SAP_CHROME_INSPECT: "9222" })).toContain(`${NOTE} in their own Chrome (edge://inspect in Edge), add localhost:9222`);
    // --network host with 0.0.0.0: the agent learns that nobody can log on, and why.
    const hostNet = headlessLogon({ SAP_CHROME_HEADLESS: "on", SAP_CHROME_INSPECT: "0.0.0.0:9222" }, { container: true, network: () => "its network link enp3s0 is one of the machine's own" });
    expect(hostNet).toContain("nobody can log on in it: SAP_CHROME_INSPECT=0.0.0.0:9222 would open the SAP window to other machines");
    expect(hostNet).toContain("Set SAP_CHROME_INSPECT=9222");
    expect(headlessLogon({ SAP_CHROME_HEADLESS: "on" })).toContain("nobody can log on in it. Ask the user to set SAP_CHROME_INSPECT");
    expect(headlessLogon({})).toBeUndefined();
    expect(headlessLogon({ SAP_CHROME_HEADLESS: "on", SAP_CHROME_CDP: "http://127.0.0.1:9333" })).toBeUndefined();
    expect(headlessLogon({ SAP_CHROME_HEADLESS: "on", SAP_BROWSER: "attach" })).toBeUndefined();
  });

  test("the instructions say it, and sap_sessions repeats it under a tab on SAP's logon page only", async () => {
    const note = headlessLogon({ SAP_CHROME_HEADLESS: "on", SAP_CHROME_INSPECT: "0.0.0.0:9222" }, { container: true, network: () => undefined });
    const { surface, client, sessions } = await headless(note);
    expect(client.getInstructions()).toContain(note!);
    surface.add({ id: "chrome:1", title: "Logon" });
    expect(await sessions()).toContain(note!);
    surface.sessions = [];
    surface.add({ id: "chrome:2", system: "XYZ", client: "100", transaction: "VA03" });
    expect(await sessions()).not.toContain(note!);
  });

  test("an action refused on SAP's logon page says it too, alone and in a batch", async () => {
    const note = headlessLogon({ SAP_CHROME_HEADLESS: "on", SAP_CHROME_INSPECT: "0.0.0.0:9222" }, { container: true, network: () => undefined })!;
    const { surface, client } = await headless(note);
    surface.add({ id: "chrome:1", title: "Logon" }, { failAct: new ActionError(LOGON_REFUSAL) });
    const act = async (args: Record<string, unknown>) => ((await client.callTool({ name: "sap_act", arguments: args })) as { content: { text?: string }[] }).content.map((c) => c.text ?? "").join("\n");
    const one = await act({ do: "okcode", value: "/nVA03" });
    expect(one).toContain(LOGON_REFUSAL);
    expect(one).toContain(note);
    const batch = await act({ actions: [{ do: "set", id: "a", value: "1" }, { do: "key", key: "Enter" }] });
    expect(batch).toContain(LOGON_REFUSAL);
    expect(batch).toContain(note);
  });

  test("without a headless window, nothing is added", async () => {
    const { surface, client, sessions } = await headless(undefined);
    expect(client.getInstructions()).not.toContain("headless");
    surface.add({ id: "chrome:1", title: "Logon" });
    expect(await sessions()).not.toContain("headless");
  });
});

// SAP-54: the answers and the tools say an action's answer is the screen, so no look follows it.
describe("an action's answer needs no sap_look after it", () => {
  test("an okcode's answer starts with the whole-screen line; a bare sap_look after it still says UNCHANGED", async () => {
    const { surface, call } = await setup();
    surface.add({ id: "chrome:1", system: "ABA", transaction: "SMEN" }, { onAct: (_a, s) => void (s.view = 'TRANSACTION VA03  PROGRAM SAPMV45A  SCREEN 102\nctxtVBAK-VBELN  field  Order = ""  (edit)\nbtn[8]  button  Execute   (F8)') });
    const r = await call("sap_act", { do: "okcode", value: "/nVA03" });
    expect(r.error).toBe(false);
    const lines = r.text.split("\n");
    expect(lines.slice(1, 3)).toEqual(["", WHOLE_SCREEN]);
    expect(lines[3]).toStartWith("TRANSACTION VA03");
    expect(r.text).not.toContain("sap_look");
    expect((await call("sap_look")).text).toStartWith(`${UNCHANGED}\nTRANSACTION VA03`);
  });
  test("sap_act says to act on its answer, sap_look what it is for, and tools/list stays within its budget", async () => {
    for (const write of ["off", "on"]) {
      const { client } = await setup({ SAP_WRITE: write }, false, false);
      const tools = (await client.listTools()).tools;
      expect(tools.find((t) => t.name === "sap_act")?.description).toContain("act on the answer; do not call sap_look.");
      expect(tools.find((t) => t.name === "sap_look")?.description).toContain("only for what the last answer lacks: more rows or columns of a table (id with rows/cols), a menu (id mbar), or an id not listed (full)");
      expect(client.getInstructions()).toContain("sap_look only for what it lacks");
      // Read on every call: 10,295 characters when this was set (SAP-54), the same number of tools; open's "key" (an
      // object by its id) added 31; sap_look's "query" (lines with a text, as grep) 104; open's key as an object
      // ({"Customer":"USCU_S04"}, as the docs show it) 112. 2026-12-09: sap_record, sap_replay and sap_history off by
      // default (0 calls in 176 Fiori bench runs, ~1.75k tokens on every model call) and sap_act's text trimmed: 6,008.
      // 2026-12-24 (0.9.0): 6,010 on main; sap_look's "help:<id>" and "help" (SAP's F1 help, SAP-24) added 69: 6,079.
      // The tool diet's budget (test/mcp/tool-diet.test.ts) stays 6,250.
      expect(JSON.stringify(tools).length).toBeLessThanOrEqual(6_100);
      expect(client.getInstructions()?.length ?? 0).toBeLessThanOrEqual(1_150);
    }
  });
});

describe("sap_record, sap_replay and sap_history are listed only on request", () => {
  const RECORD = ["sap_history", "sap_record", "sap_replay"];
  test("off by default: not listed, not in the instructions, and a call says how to turn them on", async () => {
    const saved = { r: process.env.SAP_RECORD_TOOLS, c: process.env.SAP_CODE_TOOLS };
    delete process.env.SAP_RECORD_TOOLS;
    delete process.env.SAP_CODE_TOOLS;
    try {
      const { client, call, surface } = await setup();
      surface.add({ id: "chrome:1", system: "ABA", transaction: "VA03" });
      const names = (await client.listTools()).tools.map((t) => t.name);
      for (const n of RECORD) expect(names).not.toContain(n);
      expect(names).toEqual(["sap_sessions", "sap_use", "sap_look", "sap_act", "sap_screenshot"]);
      expect(client.getInstructions()).not.toContain("sap_record");
      expect(client.getInstructions()).not.toContain("sap_history");
      for (const n of RECORD) {
        const r = await call(n, { op: "start", name: "x" });
        expect(r.error).toBe(true);
        expect(r.text).toBe(recordToolsOff(n));
        expect(r.text).toContain("SAP_RECORD_TOOLS=on");
        expect(r.text).toContain("sap-ui-automation record start");
      }
      // Nothing was acted on, nothing recorded.
      expect(surface.acts()).toEqual([]);
    } finally {
      for (const [k, v] of [["SAP_RECORD_TOOLS", saved.r], ["SAP_CODE_TOOLS", saved.c]] as const) if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  test("SAP_RECORD_TOOLS=on lists them and names them in the instructions; SAP_CODE_TOOLS=on too (a workflow starts from sap_history)", async () => {
    expect(recordToolsOn({})).toBe(false);
    for (const v of ["off", "1", "yes", ""]) expect(recordToolsOn({ SAP_RECORD_TOOLS: v })).toBe(false);
    expect(recordToolsOn({ SAP_RECORD_TOOLS: "on" })).toBe(true);
    expect(recordToolsOn({ SAP_RECORD_TOOLS: " ON " })).toBe(true);
    expect(recordToolsOn({ SAP_CODE_TOOLS: "on" })).toBe(true);
    const { client } = await setup({}, false, true);
    const names = (await client.listTools()).tools.map((t) => t.name);
    for (const n of RECORD) expect(names).toContain(n);
    expect(client.getInstructions()).toContain("Record and repeat a regression test: sap_record, then sap_replay.");
  });
});
