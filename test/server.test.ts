import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { headlessLogon } from "../src/browser/chrome.js";
import { CONFIRM_REMOVED, policyFromEnv } from "../src/core/guard.js";
import { ActionError, type Action, type Assessment } from "../src/core/types.js";
import { LOGON_REFUSAL } from "../src/core/words.js";
import { WHOLE_SCREEN } from "../src/core/views.js";
import { recordToolsOn } from "../src/record/tools.js";
import { agentName, createServer, labelOn, recordToolsOff, statusTop, UNCHANGED, withStatus } from "../src/server.js";
import { FakeSurface } from "./fakes.js";

// A desktop-open lock of this file's own keeps other test workers and a live server out.
const scopeWas = process.env.SAP_TEST_OPEN_LOCK_SCOPE;
beforeAll(() => { process.env.SAP_TEST_OPEN_LOCK_SCOPE = `${import.meta.path}:${process.pid}`; });
afterAll(() => {
  if (scopeWas === undefined) delete process.env.SAP_TEST_OPEN_LOCK_SCOPE;
  else process.env.SAP_TEST_OPEN_LOCK_SCOPE = scopeWas;
});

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

describe("a call keeps to the session it queued for (review, 2026-11-24)", () => {
  test("sap_use while a call waits does not move the waiting call", async () => {
    const { surface, call } = await setup();
    const ran: string[] = [];
    const onAct = (a: Action, s: { info: { id: string } }) => void ran.push(`${s.info.id} ${String(a.id)}`);
    surface.add({ id: "chrome:1", system: "ABA", transaction: "VA03" }, { actMs: 100, onAct });
    surface.add({ id: "chrome:2", system: "PRD", transaction: "VA03" }, { onAct });
    await call("sap_use", { session: "chrome:1" });
    const first = call("sap_act", { action: { do: "set", id: "a", value: "1" } });
    await new Promise((r) => setTimeout(r, 20));
    // Queued behind the first, for the session active now: chrome:1.
    const second = call("sap_act", { action: { do: "set", id: "b", value: "2" } });
    await new Promise((r) => setTimeout(r, 20));
    await call("sap_use", { session: "chrome:2" });
    await Promise.all([first, second]);
    expect(ran).toEqual(["chrome:1 a", "chrome:1 b"]);
  });
});

describe("fields of a batch step on a single action (review, 2026-11-24)", () => {
  test("are refused, with the batch form, and nothing runs", async () => {
    const { surface, call } = await setup();
    surface.add({ id: "chrome:1", system: "ABA" });
    const r = await call("sap_act", { action: { do: "key", key: 0, expect: { screen: "4001" } } });
    expect(r.error).toBe(true);
    expect(r.text).toContain('"expect" belongs to a step of "actions"');
    expect(surface.acts()).toEqual([]);
  });
});

describe("a new logon in the same session id starts afresh (review, 2026-11-24)", () => {
  test("a refused write on the old system does not shorten the first refusal on the new one", async () => {
    const { surface, call } = await setup();
    const s = surface.add({ id: "sapgui:/app/con[0]/ses[0]", system: "ABA", client: "800", user: "U1", transaction: "VA02" }, { assess });
    await call("sap_act", { action: { do: "key", key: 11 } });
    const repeat = await call("sap_act", { action: { do: "key", key: 11 } });
    expect(repeat.error).toBe(true);
    expect(repeat.text).not.toContain("Only the user can allow writes");
    s.info = { ...s.info, system: "PRD", client: "100" };
    const r = await call("sap_act", { action: { do: "key", key: 11 } });
    expect(r.error).toBe(true);
    expect(r.text).toContain("Only the user can allow writes (SAP_WRITE=on)");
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

describe("session list", () => {
  test("shows the origin of browser sessions, and discovery errors", async () => {
    const { surface, call } = await setup();
    surface.add({ id: "chrome:1", system: "ABA", url: "https://myhost:44300/sap/bc/gui/sap/its/webgui", where: "browser tab 'SAP'" });
    expect((await call("sap_sessions")).text).toContain("origin=https://myhost:44300");
    surface.failWith = "No Chrome to attach to.";
    expect((await call("sap_sessions")).text).toContain("webgui: No Chrome to attach to.");
    const look = await call("sap_look");
    expect(look.error).toBe(true);
    expect(look.text).toContain("No Chrome to attach to.");
    expect(look.text).not.toContain("Open SAP GUI");
  });
  test("a surface name selects a session", async () => {
    const { surface, call } = await setup();
    surface.add({ id: "chrome:1", system: "ABA", transaction: "VA03" });
    expect((await call("sap_use", { session: "webgui" })).text).toContain("SCREEN VA03");
    const one = await call("sap_look", { session: "fiori" });
    expect(one.error).toBe(true);
    expect(one.text).toContain("sap_sessions");
    expect(one.text).not.toContain("SCREEN");
  });
  test("with several sessions open, a name that matches none is still an error", async () => {
    const { surface, call } = await setup();
    surface.add({ id: "chrome:1", system: "ABA", transaction: "VA03" });
    surface.add({ id: "chrome:2", system: "XYZ", transaction: "VA01" });
    for (const tool of ["sap_look", "sap_use", "sap_screenshot"]) {
      const r = await call(tool, { session: "sapgui" });
      expect([tool, r.error]).toEqual([tool, true]);
      expect(r.text).toContain('No open SAP session matches "sapgui"');
    }
  });
  test("explicit unmatched targets cannot act, read, or select the only open session", async () => {
    const { surface, call } = await setup();
    surface.add({ id: "chrome:1", system: "ABA", transaction: "VA03" });
    for (const session of ["sapgui", "S4H", ""]) {
      for (const tool of ["sap_look", "sap_act", "sap_screenshot", "sap_use"]) {
        const args = tool === "sap_act" ? { do: "set", id: "ctxtA", value: "1", session } : { session };
        const r = await call(tool, args);
        expect(r.error).toBe(true);
        expect(r.text).toContain("sap_sessions");
      }
    }
    expect(surface.log).toHaveLength(0);
  });
});

describe("a session id that is gone", () => {
  /** A server with a Fiori and a Web GUI surface. */
  async function two() {
    const fiori = new FakeSurface("fiori");
    const webgui = new FakeSurface("webgui");
    const { server } = createServer({ policy: policyFromEnv({}), surfaces: [fiori, webgui] });
    const client = new Client({ name: "test", version: "0" }, { capabilities: {} });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { type: string; text?: string }[] };
      return { error: r.isError === true, text: r.content.map((c) => c.text ?? `<${c.type}>`).join("\n") };
    };
    return { fiori, webgui, call };
  }
  test("an old tab id cannot read or act on the only remaining session of its surface", async () => {
    const { fiori, webgui, call } = await two();
    fiori.add({ id: "chrome:OLD", system: "S4H", transaction: "Shell-home" });
    webgui.add({ id: "chrome:W1", system: "ABA", transaction: "VA03" });
    expect((await call("sap_look", { session: "chrome:OLD" })).error).toBe(false);
    // The tab was opened again: a new id.
    fiori.sessions = [];
    fiori.add({ id: "chrome:NEW", system: "S4H", transaction: "Shell-home" });
    const look = await call("sap_look", { session: "chrome:OLD" });
    expect(look.error).toBe(true);
    expect(look.text).toContain("sap_sessions");
    const act = await call("sap_act", { do: "set", id: "x", value: "1", session: "chrome:OLD" });
    expect(act.error).toBe(true);
    expect(fiori.acts()).toHaveLength(0);
    expect(webgui.acts()).toHaveLength(0);
  });
  test("with two sessions of that surface open, it stays an error", async () => {
    const { fiori, call } = await two();
    fiori.add({ id: "chrome:OLD", system: "S4H" });
    expect((await call("sap_look", { session: "chrome:OLD" })).error).toBe(false);
    fiori.sessions = [];
    fiori.add({ id: "chrome:A", system: "S4H" });
    fiori.add({ id: "chrome:B", system: "S4H" });
    const look = await call("sap_look", { session: "chrome:OLD" });
    expect(look.error).toBe(true);
  });
});

describe("one call at a time per session", () => {
  test("two actions sent together run one after the other, and the second says it waited", async () => {
    const { surface, call } = await setup();
    surface.add({ id: "chrome:1", system: "ABA", transaction: "VA03" }, { actMs: 150 });
    await call("sap_look");
    const [a, b] = await Promise.all([call("sap_act", { action: { do: "set", id: "ctxtA", value: "4990" } }), call("sap_act", { action: { do: "key", key: 0 } })]);
    const ops = surface.log.filter((l) => l.op !== "look").map((l) => `${l.op} ${l.action?.do}`);
    expect(ops).toEqual(["assess set", "act set", "act-end set", "assess key", "act key", "act-end key"]);
    expect(a.text).not.toContain("waited");
    expect(b.text.split("\n")[0]).toMatch(/^\(This call waited 0\.\d s for the call before it on this session \(\{"do":"set","id":"ctxtA","value":"4990"\}\)/);
  });

  test("a look waits for the action under way", async () => {
    const { surface, call } = await setup();
    surface.add({ id: "chrome:1", system: "ABA" }, { actMs: 150 });
    await call("sap_look");
    surface.log.length = 0;
    await Promise.all([call("sap_act", { action: { do: "key", key: 0 } }), call("sap_look")]);
    expect(surface.log.map((l) => l.op)).toEqual(["look", "assess", "look", "act", "act-end", "look", "look"]);
  });

  test("the first calls, before any session is known, queue too", async () => {
    const { surface, call } = await setup();
    surface.add({ id: "chrome:1", system: "ABA" }, { actMs: 100 });
    await Promise.all([call("sap_act", { action: { do: "set", id: "x", value: "1" } }), call("sap_act", { action: { do: "set", id: "y", value: "2" } })]);
    const ops = surface.log.filter((l) => l.op !== "look").map((l) => l.op);
    expect(ops).toEqual(["assess", "act", "act-end", "assess", "act", "act-end"]);
  });

  test("a failing action does not block the next one", async () => {
    const { surface, call } = await setup();
    const s = surface.add({ id: "chrome:1", system: "ABA" }, { actMs: 50, failAct: new Error("boom") });
    const [a, b] = await Promise.all([call("sap_act", { action: { do: "key", key: 0 } }), call("sap_act", { action: { do: "key", key: 3 } })]);
    expect([a.error, b.error]).toEqual([true, true]);
    delete s.failAct;
    expect((await call("sap_act", { action: { do: "key", key: 0 } })).error).toBe(false);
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

describe("the NUMBERS line on screens that do not show the notation (P1)", () => {
  const VA03 = 'TRANSACTION VA03  PROGRAM SAPMV45A  SCREEN 4001\nNUMBERS 1.234,56  (decimal comma: "1.000" is one thousand, "1,000" is one, "312,000" is 312)\ntxtVBAK-NETWR  field  Net Value = "1.250,00"  (read-only)\nctxtVBAK-AUDAT  field  Doc. Date = "31.05.2018"  (read-only)';
  const MB51 = 'TRANSACTION MB51  PROGRAM RM07DOCS  SCREEN 120\ncntlGRID1/shell  grid  2 rows; columns: BWART=MvT | MENGE=Qty\n  row 0: 561 | 1.000\n  row 1: 561 | 1-';
  test("unknown at first, and said so; known for the session once a screen showed it", async () => {
    const { surface, call } = await setup();
    const s = surface.add({ id: "chrome:1", system: "ABA", transaction: "MB51" }, { view: MB51 });
    const first = (await call("sap_look")).text.split("\n");
    expect(first[1]).toStartWith("NUMBERS unknown");
    s.view = VA03;
    expect((await call("sap_look")).text).not.toContain("NUMBERS unknown");
    s.view = MB51;
    const later = (await call("sap_look")).text.split("\n");
    expect(later[1]).toBe('NUMBERS 1.234,56  (decimal comma: "1.000" is one thousand, "1,000" is one, "312,000" is 312; as seen on an earlier screen; dates DD.MM.YYYY)');
    // An act's answer that shows such a number says it too, under its header; one that shows none says nothing.
    expect((await call("sap_act", { do: "key", key: 0 })).text).not.toContain("NUMBERS");
    s.onAct = (_a, x) => (x.view = MB51.replace("1.000", "2.000"));
    const acted = (await call("sap_act", { do: "key", key: 0 })).text.split("\n");
    expect(acted[2]).toBe(WHOLE_SCREEN);
    expect(acted[3]).toStartWith("TRANSACTION MB51");
    expect(acted[4]).toStartWith("NUMBERS 1.234,56");
  });
  test("whole once per session, then in brief while it stays the same; a new date format, or another session, whole again", async () => {
    const { surface, call } = await setup();
    const s = surface.add({ id: "chrome:1", system: "ABA", transaction: "MB51" }, { view: VA03.replace(/\nNUMBERS .*\n/, "\n").replace(/\nctxtVBAK-AUDAT.*$/, "") });
    const whole = 'NUMBERS 1.234,56  (decimal comma: "1.000" is one thousand, "1,000" is one, "312,000" is 312; as seen on an earlier screen)';
    expect((await call("sap_look")).text.split("\n")[1]).toBe(whole);
    s.view = MB51;
    expect((await call("sap_look")).text.split("\n")[1]).toBe("NUMBERS 1.234,56  (decimal comma)");
    // An act's answer too: the notation is in it, its examples are not.
    s.onAct = (_a, x) => (x.view = MB51.replace("1.000", "2.000"));
    expect((await call("sap_act", { do: "key", key: 0 })).text.split("\n")[4]).toBe("NUMBERS 1.234,56  (decimal comma)");
    // A date: the notation the session knows has changed, and is said whole.
    s.view = VA03;
    await call("sap_look");
    s.view = MB51;
    expect((await call("sap_look")).text.split("\n")[1]).toBe(`${whole.slice(0, -1)}; dates DD.MM.YYYY)`);
    expect((await call("sap_look")).text.split("\n")[1]).toBe("NUMBERS 1.234,56  (decimal comma; dates DD.MM.YYYY)");
    surface.add({ id: "chrome:2", system: "XYZ", transaction: "MB51" }, { view: VA03.replace(/\nNUMBERS .*\n/, "\n").replace(/\nctxtVBAK-AUDAT.*$/, "") });
    expect((await call("sap_look", { session: "chrome:2" })).text.split("\n")[1]).toBe(whole);
    // The same session id with another logon is a new session: whole again.
    s.info.user = "OTHER";
    s.view = VA03.replace(/\nNUMBERS .*\n/, "\n");
    expect((await call("sap_look", { session: "chrome:1" })).text.split("\n")[1]).toBe(`${whole.slice(0, -1)}; dates DD.MM.YYYY)`);
  });
  test("a session of the same logon (an /o session) takes the notation its sibling learnt; another user's does not", async () => {
    const { surface, call } = await setup();
    surface.add({ id: "chrome:1", system: "ABA", client: "800", user: "U1", transaction: "VA03" }, { view: VA03 });
    expect((await call("sap_look", { session: "chrome:1" })).text).toContain("NUMBERS 1.234,56");
    surface.add({ id: "chrome:2", system: "ABA", client: "800", user: "U1", transaction: "MB51" }, { view: MB51 });
    surface.add({ id: "chrome:3", system: "ABA", client: "800", user: "U2", transaction: "MB51" }, { view: MB51 });
    surface.add({ id: "chrome:4", system: "ABA", client: "900", user: "U1", transaction: "MB51" }, { view: MB51 });
    await call("sap_sessions");
    expect((await call("sap_look", { session: "chrome:2" })).text.split("\n")[1]).toStartWith("NUMBERS 1.234,56  (decimal comma");
    expect((await call("sap_look", { session: "chrome:3" })).text.split("\n")[1]).toStartWith("NUMBERS unknown");
    expect((await call("sap_look", { session: "chrome:4" })).text.split("\n")[1]).toStartWith("NUMBERS unknown");
  });
  test("the user's setting, when the surface reads it, comes first", async () => {
    const { surface, call } = await setup();
    surface.add({ id: "chrome:1", system: "ABA", transaction: "MB51" }, { view: MB51, notation: { sign: ".", date: "MM/DD/YYYY" } });
    const v = (await call("sap_look")).text.split("\n");
    expect(v[1]).toBe('NUMBERS 1,234.56  (decimal point: "1,000" is one thousand, "1.000" is one; the user\'s setting; dates MM/DD/YYYY)');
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
});

describe("parallel sessions", () => {
  test('"/oVA03" in Web GUI follows the new browser window SAP opened, as in SAP GUI', async () => {
    const { surface, call } = await setup();
    surface.add(
      { id: "chrome:1", system: "ABA", client: "800", transaction: "SMEN" },
      { onAct: (a) => (a.do === "okcode" && a.value === "/oVA03" ? void surface.add({ id: "chrome:2", openerSession: "chrome:1", system: "ABA", client: "800", transaction: "VA03" }) : undefined) },
    );
    const r = await call("sap_act", { action: { do: "okcode", value: "/oVA03" } });
    expect(r.error).toBe(false);
    expect(r.text).toContain("A new session opened");
    // Its id, and the old one's: a bare number is a place in sap_sessions' list, which agents mistook for a window number.
    expect(r.text).toContain('pass its id, session "chrome:2" for this one and "chrome:1" for the one before');
    const list = await call("sap_sessions");
    expect(list.text).toMatch(/\* webgui ABA \(800\).*VA03/);
  });

  test("two concurrent opens follow their respective opener even when an unrelated tab appears", async () => {
    const { surface, call } = await setup();
    for (const id of ["a", "b"]) {
      surface.add({ id, transaction: "SMEN" }, { onAct: () => {
        surface.add({ id: id + "-other", transaction: "VA03" });
        surface.add({ id: id + "-child", openerSession: id, transaction: "VA03" }, { view: id + " order" });
      } });
    }
    const results = await Promise.all(["a", "b"].map(session => call("sap_act", { session, newSession: "VA03" })));
    for (const [i, id] of ["a", "b"].entries()) {
      expect(results[i]?.error).toBe(false);
      expect(results[i]?.text).toContain(`session "${id}-child" for this one and "${id}" for the one before`);
      expect((await call("sap_look", { session: id + "-child" })).text).toContain(id + " order");
      expect((await call("sap_look", { session: id })).text).toContain("SMEN");
    }
  });

  test("an unrelated window at the requested transaction cannot stand in for a missing child", async () => {
    const { surface, call } = await setup();
    surface.add({ id: "source", transaction: "SMEN" }, { onAct: () => {
      surface.add({ id: "unrelated", transaction: "VA03" });
    } });
    const r = await call("sap_act", { newSession: "VA03" });
    expect(r.error).toBe(true);
    expect(r.text).toContain("List sap_sessions before retrying");
    expect((await call("sap_look")).text).toContain("SMEN");
    expect(surface.acts()).toHaveLength(1);
  }, 15_000);

  test("multiple new tabs from one opener leave the source selected", async () => {
    const { surface, call } = await setup();
    surface.add({ id: "source", transaction: "SMEN" }, { onAct: () => {
      for (const id of ["left", "right"]) surface.add({ id, openerSession: "source", transaction: "VA03" });
    } });
    const r = await call("sap_act", { newSession: "VA03" });
    expect(r.error).toBe(true);
    expect(r.text).toContain("Several new sessions");
    expect((await call("sap_look")).text).toContain("SMEN");
  });

  test.each([
    ["sapgui:/app/con[0]/ses[0]", "sapgui:/app/con[0]/ses[1]", "sapgui:/app/con[1]/ses[1]", undefined],
    ["sapgui:diag:1:0", "sapgui:diag:1:1", "sapgui:diag:2:1", "diag"],
  ] as const)("desktop open from %s selects the new mode on the same connection", async (source, child, other, method) => {
    const surface = new FakeSurface("sapgui", method);
    surface.add({ id: source, transaction: "SMEN" }, { onAct: () => {
      for (const id of [other, child]) surface.add({ id, transaction: "VA03" });
    } });
    const { server } = createServer({ surfaces: [surface], policy: policyFromEnv({ SAP_WRITE: "off" }), structured: true });
    const client = new Client({ name: "test", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    try {
      const result = await client.callTool({ name: "sap_act", arguments: { session: source, newSession: "VA03" } });
      expect(result.structuredContent).toMatchObject({ sessionOpen: { source, child, outcome: "opened" } });
    } finally {
      await client.close();
      await server.close();
    }
  });

  test("a fresh Web GUI tab receives the guarded navigation while the source keeps its order", async () => {
    const { surface, call } = await setup({ SAP_BLOCK_TCODES: "VA02" });
    surface.add({ id: "source", transaction: "VA03" }, { view: "order A", openWebGuiTab: async () => {
      surface.add({ id: "child", transaction: "SMEN" }, { onAct: (a, s) => {
        expect(a.value).toBe("/nVA03");
        s.info.transaction = "VA03 (start)";
        s.view = "order lookup";
      } });
      return { id: "child", verified: true };
    } });
    expect((await call("sap_act", { session: "source", newSession: "VA02" })).error).toBe(true);
    expect(surface.sessions).toHaveLength(1);
    const opened = await call("sap_act", { session: "source", newSession: "VA03" });
    expect(opened.error).toBe(false);
    expect(opened.text).toContain('Original session: "source". New session: "child".');
    expect((await call("sap_look", { session: "source" })).text).toContain("order A");
    expect(surface.acts()).toEqual([{ do: "okcode", value: "/nVA03" }]);
  });

  test("newSession with actions: the actions run in the new session, guarded there (bench INV-09: refused, a turn lost)", async () => {
    const { surface, call } = await setup();
    surface.add({ id: "source", transaction: "VA03" }, { view: "order A", openWebGuiTab: async () => {
      surface.add({ id: "child", transaction: "SMEN" }, {
        onAct: (a, s) => {
          if (a.do === "okcode") s.info.transaction = "MMBE";
          s.view = `stock ${String(a.value ?? a.do)}`;
        },
        assess: (a) => (a.do === "press" ? { risk: "commit", reason: "may write" } : { risk: "navigate", reason: "" }),
      });
      return { id: "child", verified: true };
    } });
    const r = await call("sap_act", { session: "source", newSession: "MMBE", actions: [{ do: "set", id: "ctxtMS_MATNR-LOW", value: "M-01" }, { do: "press", id: "btn[8]" }] });
    expect(r.text).toContain('New session "child" opened at MMBE; the one before is "source".');
    // The set ran in the new session; the press may write and writes are off: refused there, as in any batch.
    expect(surface.acts()).toEqual([{ do: "okcode", value: "/nMMBE" }, { do: "set", id: "ctxtMS_MATNR-LOW", value: "M-01" }]);
    expect(r.error).toBe(true);
    expect((await call("sap_look", { session: "source" })).text).toContain("order A");
  });

  test("newSession with actions on SAP GUI: /o, then the actions in the new mode", async () => {
    const source = "sapgui:/app/con[0]/ses[0]";
    const child = "sapgui:/app/con[0]/ses[1]";
    const surface = new FakeSurface("sapgui");
    surface.add({ id: source, transaction: "SMEN" }, { onAct: () => {
      surface.add({ id: child, transaction: "MMBE" }, { view: "stock list" });
    } });
    const { server } = createServer({ surfaces: [surface], policy: policyFromEnv({ SAP_WRITE: "off" }), structured: true });
    const client = new Client({ name: "test", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    try {
      const result = (await client.callTool({ name: "sap_act", arguments: { session: source, newSession: "MMBE", actions: [{ do: "set", id: "ctxtMS_MATNR-LOW", value: "M-01" }] } })) as { isError?: boolean; content: { text?: string }[]; structuredContent?: unknown };
      expect(result.content[0]?.text).toContain(`New session "${child}" opened at MMBE`);
      expect(result.isError).not.toBe(true);
      expect(result.structuredContent).toMatchObject({ sessionOpen: { source, child, outcome: "opened" } });
      expect(surface.acts()).toEqual([{ do: "okcode", value: "/oMMBE" }, { do: "set", id: "ctxtMS_MATNR-LOW", value: "M-01" }]);
    } finally {
      await client.close();
      await server.close();
    }
  });

  test("newSession with a step the batch refuses: refused before the session opens, nothing ran", async () => {
    const { surface, call } = await setup();
    let opened = 0;
    surface.add({ id: "source", transaction: "VA03" }, { openWebGuiTab: async () => {
      opened++;
      surface.add({ id: "child", transaction: "SMEN" }, { onAct: (_, s) => { s.info.transaction = "VA03"; } });
      return { id: "child", verified: true };
    } });
    const r = await call("sap_act", { session: "source", newSession: "VA03", actions: [{ do: "okcode", value: "/oVA02" }] });
    expect(r.error).toBe(true);
    expect(r.text).toContain('Refused: action 1 of 1: "/oVA02" opens a new session');
    expect(r.text).toContain("Nothing ran: no session was opened.");
    const bad = await call("sap_act", { session: "source", newSession: "VA03", actions: [{ do: "set", id: "x", value: "1" }, { do: "fly" }] });
    expect(bad.error).toBe(true);
    expect(bad.text).toContain("Action 2 of 2:");
    expect(opened).toBe(0);
    expect(surface.acts()).toEqual([]);
  });

  test("newSession with actions on SAP GUI when no new mode is found: an error, the actions did not run", async () => {
    const source = "sapgui:/app/con[0]/ses[0]";
    const surface = new FakeSurface("sapgui");
    surface.add({ id: source, transaction: "SMEN" }, { view: "menu" });
    const { server } = createServer({ surfaces: [surface], policy: policyFromEnv({ SAP_WRITE: "off" }), structured: true, pollMs: 1 });
    const client = new Client({ name: "test", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    try {
      const result = (await client.callTool({ name: "sap_act", arguments: { session: source, newSession: "MMBE", actions: [{ do: "set", id: "ctxtMS_MATNR-LOW", value: "M-01" }] } })) as { isError?: boolean; content: { text?: string }[] };
      const all = result.content.map((c) => c.text ?? "").join("\n");
      expect(result.isError).toBe(true);
      expect(all).toContain("Could not verify a new session");
      expect(surface.acts()).toEqual([{ do: "okcode", value: "/oMMBE" }]);
    } finally {
      await client.close();
      await server.close();
    }
  });

  test("newSession with a plain look opens the session only; another key beside it gives the form to send", async () => {
    const { surface, call } = await setup();
    surface.add({ id: "source", transaction: "VA03" }, { openWebGuiTab: async () => {
      surface.add({ id: "child", transaction: "SMEN" }, { onAct: (_, s) => { s.info.transaction = "MMBE"; } });
      return { id: "child", verified: true };
    } });
    const bad = await call("sap_act", { session: "source", newSession: "MMBE", do: "set", id: "x", value: "1" });
    expect(bad.error).toBe(true);
    expect(bad.text).toContain('beside newSession: put the actions in "actions", e.g. {"newSession":"MMBE","actions":[');
    expect(surface.acts()).toEqual([]);
    const r = await call("sap_act", { session: "source", newSession: "MMBE", actions: [{ do: "look" }] });
    expect(r.error).toBe(false);
    expect(r.text).toContain('New session: "child"');
    expect(surface.acts()).toEqual([{ do: "okcode", value: "/nMMBE" }]);
  });

  test("a tab awaiting sign-in can be recovered by ID without sending the transaction", async () => {
    const surface = new FakeSurface("webgui");
    surface.add({ id: "source" }, { openWebGuiTab: async () => ({ id: "child", verified: false }) });
    const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "confirm" }), surfaces: [surface], structured: true });
    const client = new Client({ name: "test", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    try {
      const result = await client.callTool({ name: "sap_act", arguments: { session: "source", newSession: "VA03" } });
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({ sessionOpen: { source: "source", child: "child", outcome: "needs_attention" } });
      expect(surface.acts()).toEqual([]);
    } finally {
      await client.close();
      await server.close();
    }
  });

  test("unverified navigation leaves the child identifiable and sends the command once", async () => {
    const { surface, call } = await setup();
    surface.add({ id: "source" }, { view: "order A", openWebGuiTab: async () => {
      surface.add({ id: "child", transaction: "SMEN" }, { view: "start screen" });
      return { id: "child", verified: true };
    } });
    const result = await call("sap_act", { session: "source", newSession: "VA03" });
    expect(result.error).toBe(true);
    expect(result.text).toContain('New session: "child"');
    expect(result.text).toContain("Could not verify VA03");
    expect((await call("sap_look", { session: "child" })).text).toContain("start screen");
    expect((await call("sap_look", { session: "source" })).text).toContain("order A");
    expect(surface.acts()).toEqual([{ do: "okcode", value: "/nVA03" }]);
  });

  test("the child tab's assessment can refuse navigation under writes off", async () => {
    const { surface, call } = await setup();
    surface.add({ id: "source", transaction: "VA03" }, { openWebGuiTab: async () => {
      surface.add({ id: "child", transaction: "SMEN" }, { assess: () => ({ risk: "commit", reason: "may write" }) });
      return { id: "child", verified: true };
    } });
    expect((await call("sap_act", { newSession: "VA03" })).error).toBe(true);
    expect(surface.acts()).toEqual([]);
  });

  test("opening another session respects the blocked transaction list", async () => {
    const { surface, call } = await setup({ SAP_BLOCK_TCODES: "VA02" });
    surface.add({ id: "source", transaction: "SMEN" });
    expect((await call("sap_act", { newSession: "VA02" })).error).toBe(true);
    expect(surface.acts()).toEqual([]);
  });

  test("concurrent opens on a Web GUI source send /o only once when SAP returns the limit popup", async () => {
    const { surface, call } = await setup();
    const popup = 'WINDOW wnd[1]  "Information"\nwnd[1]/usr/txtMESSTXT1  "Maximum number of SAP GUI sessions reached"';
    surface.add({ id: "chrome:1", transaction: "SMEN" }, {
      view: "SCREEN SMEN",
      onAct: (_, s) => { s.view = popup; },
    });
    const results = await Promise.all([1, 2].map(() => call("sap_act", { session: "chrome:1", newSession: "VA03" })));
    for (const r of results) {
      expect(r.error).toBe(true);
      expect(r.text).toContain("normal Web GUI start URL");
      expect(r.text).toContain("Source: chrome:1");
    }
    expect(surface.acts()).toHaveLength(1);
  });

  test("a status-bar limit suppresses the open only while SAP shows it", async () => {
    const { surface, call } = await setup();
    const source = surface.add({ id: "source", transaction: "SMEN" }, {
      view: "sbar  status  I: Maximum number of GUI sessions reached",
      onAct: () => { surface.add({ id: "child", openerSession: "source", transaction: "VA03" }); },
    });
    expect((await call("sap_act", { newSession: "VA03" })).error).toBe(true);
    expect(surface.acts()).toHaveLength(0);
    source.view = 'WINDOW wnd[0]  "SAP Easy Access"\ntxtNOTE  field  Note = "Maximum number of GUI sessions reached"';
    expect((await call("sap_act", { newSession: "VA03" })).error).toBe(false);
    expect(surface.acts()).toHaveLength(1);
  });

  test("sap_sessions marks a Web GUI tab SAP shows no system for as not verified", async () => {
    const { surface, call } = await setup();
    surface.add({ id: "chrome:1", system: "ABA", client: "800", user: "JDOE" });
    surface.add({ id: "chrome:2", title: "SAP Easy Access" });
    const lines = (await call("sap_sessions")).text.split("\n");
    expect(lines[0]).not.toContain("not verified");
    expect(lines[1]).toContain("id=chrome:2  (not verified: SAP shows no system yet; call sap_sessions again before using it)");
  });

  test("a call keeps to the session it queued for, even when another becomes active while it waits", async () => {
    const { surface, call } = await setup();
    surface.add({ id: "chrome:1", system: "ABA", transaction: "VA01" }, { actMs: 200 });
    surface.add({ id: "chrome:2", system: "ABA", transaction: "VA03" });
    await call("sap_use", { session: "chrome:1" });
    // An action holds session 1; a look on the active session (1) queues behind it.
    const acting = call("sap_act", { action: { do: "set", id: "x", value: "1" } });
    await new Promise((res) => setTimeout(res, 20));
    const looking = call("sap_look", {});
    await new Promise((res) => setTimeout(res, 20));
    // Meanwhile another call makes session 2 the active one: on its own lane, it does not wait.
    const used = await call("sap_use", { session: "chrome:2" });
    expect(used.text).toContain("VA03");
    await acting;
    // The waiting look still reads session 1, the one it queued for.
    expect((await looking).text).toContain("VA01");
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
      // Said once in the instructions and once in sap_look's description (SAP-34: no third time in sap_act's).
      expect(client.getInstructions()).toContain("Act from each sap_act answer; sap_look only for what it lacks.");
      expect(tools.find((t) => t.name === "sap_look")?.description).toContain("only for what the last answer lacks (table rows, a menu, an id not listed)");
      // Read on every call: 10,295 characters when this was set (SAP-54), the same number of tools; open's "key" (an
      // object by its id) added 31; sap_look's "query" (lines with a text, as grep) 104; open's key as an object
      // ({"Customer":"USCU_S04"}, as the docs show it) 112. 2026-12-09: sap_record, sap_replay and sap_history off by
      // default (0 calls in 176 Fiori bench runs, ~1.75k tokens on every model call) and sap_act's text trimmed: 6,008.
      // 2026-12-20 (SAP-34): shorter texts and schemas, 6,347 -> 4,523 and instructions 1,143 -> 840 (test/tool-diet.test.ts).
      expect(JSON.stringify(tools).length).toBeLessThanOrEqual(4_550);
      expect(client.getInstructions()?.length ?? 0).toBeLessThanOrEqual(850);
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
