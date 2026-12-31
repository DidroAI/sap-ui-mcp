/**
 * The tool surface an agent sees: what tools/list holds (schemas,
 * annotations), the input shapes sap_act takes, and what the answers say.
 */
import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { CONFIRM_REMOVED, policyFromEnv } from "../../src/guard/guard.js";
import { type Action, ActionError, type Assessment } from "../../src/core/types.js";
import { goOnText } from "../../src/mcp/record-tools.js";
import { recorderOptionsFromEnv } from "../../src/record/recorder.js";
import { createServer } from "../../src/mcp/server.js";
import { closestFioriIds, noControl, popupInTheWay, viewHandles } from "../../src/surfaces/fiori/risk.js";
import { verbFor } from "../../src/surfaces/webgui/controls.js";
import { confirmRemovedLogNote } from "../../src/mcp/stdio.js";
import { FakeSurface } from "../helpers/fakes.js";
import { tempDirs } from "../helpers/tmp.js";
import { withNextStep } from "../../src/mcp/texts.js";
import { codeFromEnv, type ServerOptions } from "../../src/mcp/options.js";
import { greyedOut } from "../../src/guard/words.js";

const tmp = tempDirs();

/** Save (key 11) commits; everything else navigates. */
const assess = (a: Action): Assessment => (a.do === "key" && a.key === 11 ? { risk: "commit", reason: "key 11: Save" } : { risk: "navigate", reason: a.do });

/** The record tools are listed here, so that the checks on every tool cover them (the default is in server/server.test.ts). */
async function setup(env: Record<string, string> = {}, more: Partial<ServerOptions> = {}) {
  const surface = new FakeSurface("webgui");
  const { server } = createServer({ policy: policyFromEnv(env), surfaces: [surface], recordTools: true, ...more });
  const client = new Client({ name: "test", version: "0" }, { capabilities: {} });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { type: string; text?: string }[]; structuredContent?: Record<string, unknown> };
    return { error: r.isError === true, text: r.content.map((c) => c.text ?? `<${c.type}>`).join("\n"), structured: r.structuredContent };
  };
  return { surface, client, call };
}

describe("tools/list", () => {
  test('no input schema carries "$schema"', async () => {
    for (const write of ["off", "confirm", "on"]) {
      const { client } = await setup({ SAP_WRITE: write });
      const { tools } = await client.listTools();
      expect(tools.length).toBeGreaterThan(6);
      expect(JSON.stringify(tools)).not.toContain('"$schema"');
      // The spec's default, said for every tool by the SDK.
      expect(JSON.stringify(tools)).not.toContain('"taskSupport":"forbidden"');
    }
  });

  test("annotations: a closed system everywhere; reads are idempotent; acting is destructive with writes on", async () => {
    const { client } = await setup({ SAP_WRITE: "on" });
    const { tools } = await client.listTools();
    const of = (name: string) => tools.find((t) => t.name === name)?.annotations ?? {};
    for (const t of tools) expect([t.name, t.annotations?.openWorldHint]).toEqual([t.name, false]);
    for (const name of ["sap_look", "sap_sessions", "sap_screenshot"]) expect([name, of(name).readOnlyHint, of(name).idempotentHint]).toEqual([name, true, true]);
    for (const name of ["sap_act", "sap_replay"]) expect([name, of(name).destructiveHint]).toEqual([name, true]);
    expect([of("sap_use").readOnlyHint, of("sap_use").idempotentHint]).toEqual([true, true]);
  });
  test("acting is destructive when a write or a log off can run: by default, the client's approval is the question", async () => {
    for (const [env, want] of [
      [{}, true],
      [{ SAP_WRITE: "confirm" }, false],
      [{ SAP_WRITE: "off" }, false],
      [{ SAP_WRITE: "confirm", SAP_ALLOW_LOGOFF: "on" }, true],
      [{ SAP_WRITE: "off", SAP_ALLOW_LOGOFF: "on" }, true],
      [{ SAP_WRITE: "on" }, true],
    ] as const) {
      const { client } = await setup(env);
      const { tools } = await client.listTools();
      for (const name of ["sap_act", "sap_replay"]) expect([env, name, tools.find((t) => t.name === name)?.annotations?.destructiveHint]).toEqual([env, name, want]);
    }
  });
  test("the server says who it is", async () => {
    const { client } = await setup({});
    expect(client.getServerVersion()).toMatchObject({ name: "sap-ui-automation", title: "SAP UI MCP", websiteUrl: "https://github.com/DidroAI/sap-ui-mcp" });
  });
});

describe("arguments that do not fit (agent-practice review, 2026-11-24)", () => {
  test("are said in plain words, with the field", async () => {
    const { client } = await setup({});
    const r = (await client.callTool({ name: "sap_look", arguments: { full: "yes" } })) as { isError?: boolean; content: { text: string }[] };
    expect(r.isError).toBe(true);
    expect(r.content[0]?.text).toBe('sap_look was called with arguments that do not fit: "full": expected boolean, received string. The tool\'s description lists its fields.');
  });
  test('sap_record takes "do" for "op"', async () => {
    const { client } = await setup({});
    const r = (await client.callTool({ name: "sap_record", arguments: { do: "help" } })) as { isError?: boolean; content: { text: string }[] };
    expect(r.isError).toBeFalsy();
    expect(r.content[0]?.text).toStartWith("sap_record ops");
  });
  test("a tool without parameters says it takes none", async () => {
    const { client } = await setup({});
    const { tools } = await client.listTools();
    expect(tools.find((t) => t.name === "sap_sessions")?.inputSchema).toEqual({ type: "object", properties: {}, additionalProperties: false });
  });
});

describe("descriptions as instructions", () => {
  test("each description fits what clients show whole (under 4,096 characters), and says when to use the tool", async () => {
    for (const write of ["off", "confirm", "on"]) {
      const { client } = await setup({ SAP_WRITE: write });
      for (const t of (await client.listTools()).tools) {
        expect([t.name, (t.description ?? "").length < 4096]).toEqual([t.name, true]);
        expect(t.description).toStartWith("Use ");
      }
    }
  });
  test("the first 512 characters of the instructions name the user's words and where to start", async () => {
    const { client } = await setup();
    const head = (client.getInstructions() ?? "").slice(0, 512);
    for (const w of ["SAP GUI", "Web GUI", "Fiori", "VA01", "ALV", "popup", "sap_look", "okcode /n<transaction>", "never logs on"]) expect([w, head.includes(w)]).toEqual([w, true]);
  });
  test("the instructions start with /n only where it drops no unsaved input of a session the agent did not open", async () => {
    const { client } = await setup();
    const head = (client.getInstructions() ?? "").slice(0, 512);
    expect(head).toContain("okcode /n<transaction> on a session you opened or one that shows no unsaved input");
    expect(head).toContain("otherwise, or with no transaction, start with sap_look");
  });
  test("sap_act exposes action and batch guidance on their input fields", async () => {
    const { client } = await setup();
    const act = (await client.listTools()).tools.find(t => t.name === "sap_act")!;
    const fields = act.inputSchema.properties as Record<string, { description?: string; items?: { properties?: Record<string, { description?: string }> } }>;
    expect(fields.value?.description).toContain("/nVA03");
    expect(fields.key?.description).toContain("Enter");
    expect(fields.actions?.description).toContain("20");
    expect(fields.actions?.items?.properties?.expect?.description).toContain("popup");
  });
  test('sap_record {"op":"help"} gives every op with an example; the description does not', async () => {
    const { client, call } = await setup();
    const help = await call("sap_record", { op: "help" });
    expect(help.error).toBe(false);
    for (const op of ["start", "assert", "variable", "capture", "note", "undo", "status", "history", "code", "stop", "list", "export"]) expect([op, help.text.includes(`{"op":"${op}"`)]).toEqual([op, true]);
    const record = (await client.listTools()).tools.find((t) => t.name === "sap_record")!;
    expect((record.inputSchema.properties?.op as { description: string }).description).toContain("help");
    expect(record.description).not.toContain('{"op":"capture"');
  });
});

describe("the code: line", () => {
  const recording = async (code?: boolean) => {
    const dir = tmp.sync("sap-surface-");
    const s = await setup({}, { record: recorderOptionsFromEnv({ SAP_RECORD_DIR: dir }, "test"), ...(code === undefined ? {} : { code }) });
    s.surface.add({ id: "chrome:1", system: "ABA", transaction: "VA03" }, { assess, view: "TRANSACTION VA03  PROGRAM SAPMV45A  SCREEN 102\nctxtVBAK-VBELN  field  Order = \"\"  (edit)" });
    return s;
  };
  test("is off by default, on while a recording is on, in single answers and in a batch", async () => {
    const { call } = await recording();
    expect((await call("sap_act", { do: "set", id: "ctxtVBAK-VBELN", value: "1" })).text).not.toContain("code:");
    expect((await call("sap_act", { actions: [{ do: "set", id: "ctxtVBAK-VBELN", value: "2" }] })).text).not.toContain("code:");
    // The draft needs no recording.
    expect((await call("sap_record", { op: "code" })).text).toContain('await sap.set("ctxtVBAK-VBELN", "2");');
    expect((await call("sap_record", { op: "start", name: "t" })).error).toBe(false);
    expect((await call("sap_act", { do: "set", id: "ctxtVBAK-VBELN", value: "3" })).text).toContain('code: await sap.set("ctxtVBAK-VBELN", "3");');
    expect((await call("sap_act", { actions: [{ do: "set", id: "ctxtVBAK-VBELN", value: "4" }] })).text).toContain('code:\nawait sap.set("ctxtVBAK-VBELN", "4");');
    await call("sap_record", { op: "stop" });
    expect((await call("sap_act", { do: "set", id: "ctxtVBAK-VBELN", value: "5" })).text).not.toContain("code:");
  });
  test("SAP_CODE forces it: off even while recording, on without a recording", async () => {
    const off = await recording(false);
    await off.call("sap_record", { op: "start", name: "t" });
    expect((await off.call("sap_act", { do: "set", id: "ctxtVBAK-VBELN", value: "1" })).text).not.toContain("code:");
    const on = await recording(true);
    expect((await on.call("sap_act", { do: "set", id: "ctxtVBAK-VBELN", value: "1" })).text).toContain("code: await sap.set");
    expect([codeFromEnv("on"), codeFromEnv("OFF"), codeFromEnv(undefined), codeFromEnv("")]).toEqual([true, false, undefined, undefined]);
  });
});

describe("sap_act's input: flat, with the older action object as an alias", () => {
  const cases: Record<string, unknown>[] = [
    { do: "set", id: "ctxtVBAK-AUART", value: "OR" },
    { do: "key", key: 0 },
    { do: "check", id: "chkX", value: false },
    { do: "grid", id: "cntlGRID/shellcont/shell", row: 3, col: "VBELN", how: "double" },
    { do: "scroll", id: "tblX", to: "next" },
    { do: "okcode", value: "/nVA03" },
  ];
  test("the same action reaches the surface either way", async () => {
    for (const a of cases) {
      const flat = await setup();
      flat.surface.add({ id: "chrome:1", system: "ABA" }, { assess });
      const old = await setup();
      old.surface.add({ id: "chrome:1", system: "ABA" }, { assess });
      const r1 = await flat.call("sap_act", a);
      const r2 = await old.call("sap_act", { action: a });
      expect([a, r1.error]).toEqual([a, false]);
      expect(r1.text).toBe(r2.text);
      expect(flat.surface.log).toEqual(old.surface.log);
      expect(flat.surface.acts().length).toBe(1);
    }
  });
  test('"timing" and "timeout" go with a flat action as they did inside "action"', async () => {
    const { surface, call } = await setup();
    surface.add({ id: "chrome:1", system: "ABA" }, { timing: "5 ms" });
    const r = await call("sap_act", { do: "key", key: 0, timeout: 300, timing: true });
    expect(r.text).toContain("(timing:");
    expect(surface.acts()).toEqual([{ do: "key", key: 0, timeout: 300 }]);
  });
  test("both shapes at once, or a flat action with actions, is refused and nothing runs", async () => {
    const { surface, call } = await setup();
    surface.add({ id: "chrome:1", system: "ABA" }, { assess });
    expect((await call("sap_act", { do: "key", key: 0, action: { do: "key", key: 0 } })).error).toBe(true);
    // A top-level action that is not a copy of the first step (a copy runs the batch: test/act/call-shapes.test.ts).
    expect((await call("sap_act", { do: "key", key: 0, actions: [{ do: "key", key: 3 }] })).error).toBe(true);
    expect(surface.log).toEqual([]);
  });
  test("an object as value is refused by the schema", async () => {
    const { surface, call } = await setup();
    surface.add({ id: "chrome:1", system: "ABA" }, { assess });
    expect((await call("sap_act", { do: "set", id: "x", value: { a: 1 } })).error).toBe(true);
    expect(surface.log).toEqual([]);
  });
});

describe("error answers say what to do next", () => {
  test("SAP_WRITE=confirm, removed: the first answer and the refusal say it means off now, and how to allow writes", async () => {
    const { surface, call } = await setup({ SAP_WRITE: "confirm" });
    surface.add({ id: "chrome:1", system: "ABA", client: "800", transaction: "VA02" }, { assess });
    const look = await call("sap_look");
    expect(look.text).toStartWith(`NOTE: ${CONFIRM_REMOVED}`);
    const r = await call("sap_act", { do: "key", key: 11 });
    expect(r.error).toBe(true);
    for (const w of ["writes are off", "look for another way", "SAP_WRITE=on to allow writes"]) expect([w, r.text.includes(w)]).toEqual([w, true]);
    expect(r.text).not.toContain("elicitation");
    expect(surface.acts()).toEqual([]);
  });
  test("by default (never chosen) a write runs", async () => {
    const { surface, call } = await setup();
    surface.add({ id: "chrome:1", system: "ABA", client: "800", transaction: "VA02" }, { assess });
    expect((await call("sap_look")).text).not.toContain("NOTE:");
    expect((await call("sap_act", { do: "key", key: 11 })).error).toBe(false);
    expect(surface.acts()).toEqual([{ do: "key", key: 11 }]);
  });
  test("the server log says once that confirm was removed and means off, and how to allow writes", () => {
    expect(confirmRemovedLogNote({ SAP_WRITE: "confirm" })).toBe(`sap-ui-automation: ${CONFIRM_REMOVED}`);
    for (const env of [{}, { SAP_WRITE: "" }, { SAP_WRITE: "off" }, { SAP_WRITE: "on" }]) expect(confirmRemovedLogNote(env)).toBeUndefined();
  });
  test("a write refused with writing off, on a screen the user sees: left for the user, who presses it (2026-12-05)", async () => {
    const { surface, call } = await setup({ SAP_WRITE: "off" });
    surface.add({ id: "chrome:1", system: "ABA" }, { assess });
    const r = await call("sap_act", { do: "key", key: 11 });
    expect(r.error).toBe(true);
    expect(r.text).toContain('It is left for the user: stop and ask the user to press "Save" (Ctrl+S) in their SAP tab; say what you prepared. Stay on this screen: do not leave, discard, retry or look for another way.');
    expect(r.text).toContain("The document stays locked until they save or leave.");
    // The lock is released only when the user will not save (live 2026-11-20: VA02 and MM02 were left locked).
    expect(r.text).toContain('If the user will not save it, release the lock by leaving without saving: {"do":"okcode","value":"/n"}.');
    expect(r.text).not.toContain("Do not look for another way");
    expect(surface.acts()).toEqual([]);
    // The second refusal says it in one line, still without running it.
    const again = await call("sap_act", { do: "key", key: 11 });
    expect(again.error).toBe(true);
    expect(again.text).toContain('writes are off. This step is left to the user: stop and ask the user to press "Save" (Ctrl+S) in their SAP tab; say what you prepared. Stay on this screen; do not retry.');
    expect(surface.acts()).toEqual([]);
  });
  test("a write refused with writing off in a headless SAP window: nobody sees it, so leave as before", async () => {
    const { surface, call } = await setup({ SAP_WRITE: "off" }, { headless: true });
    surface.add({ id: "chrome:1", system: "ABA" }, { assess });
    const r = await call("sap_act", { do: "key", key: 11 });
    expect(r.error).toBe(true);
    expect(r.text).toContain('This step is left to the user: tell the user what you prepared (the values), so they can enter it in their own SAP and press "Save" (Ctrl+S). Do not look for another way.');
    // How to leave so the lock is released (live 2026-11-20: VA02 and MM02 were left open and locked).
    expect(r.text).toContain('leave without saving to release the lock. Use {"do":"okcode","value":"/n"}');
    expect(r.text).toContain("stay on the screen and ask the user");
    expect(r.text).not.toContain("left for the user");
    expect(surface.acts()).toEqual([]);
  });
  test('"read-only" and "does not scroll" add the next step, with the screen', async () => {
    for (const message of ["ctxtVBAK-VKORG is read-only.", "tblX does not scroll."]) {
      const { surface, call } = await setup();
      surface.add({ id: "chrome:1", system: "ABA" }, { view: "TRANSACTION VA01  PROGRAM SAPMV45A  SCREEN 101\nsbar  status  W: Check the date", failAct: new ActionError(message) });
      const r = await call("sap_act", { do: "set", id: "ctxtVBAK-VKORG", value: "1000" });
      expect(r.error).toBe(true);
      expect(r.text).toStartWith(`${message}\nNext: read the status bar and any popup`);
      expect(r.text).toContain("W: Check the date");
    }
    expect(withNextStep("No control ctxtX.")).toBe("No control ctxtX.");
    // Web Dynpro: no status bar, no wnd[1]; a message that already says what to do next gets nothing more.
    expect(withNextStep("field _cfg_element_2 is read-only: it cannot be typed into.", "webdynpro")).toBe("field _cfg_element_2 is read-only: it cannot be typed into.\nNext: read MESSAGES and any popup WINDOW in the screen below and answer the popup first. Otherwise the app does not offer it in this state.");
    const greyed = 'button next_step_cp "Next" is greyed out: SAP does not offer it on this screen now, so nothing was sent. Look at the screen for what is offered, or what has to be filled in first.';
    expect(withNextStep(greyed, "webdynpro")).toBe(greyed);
    // SAP GUI's greyed-out answer still gets the hint: a pending warning or popup keeps the control closed.
    const diag = greyedOut('btn[11] "Save"');
    expect(withNextStep(diag)).toStartWith(`${diag}\nNext: read the status bar and any popup`);
  });
  test("a failed replay says how to go on (from, repair); the schema no longer does", async () => {
    const text = goOnText(4);
    for (const w of ['"from":4', '"repair":{"why"', "before|instead|after", '"capture":{"var"', "nothing is saved", "Do not replay to retry a failed write"]) expect([w, text.includes(w)]).toEqual([w, true]);
    const { client } = await setup();
    const replay = (await client.listTools()).tools.find((t) => t.name === "sap_replay");
    expect(JSON.stringify(replay)).not.toContain("before|instead|after");
  });
});

/**
 * Fewer failed calls (0.8.3 release check: 0.29 failed calls a run, the v1 bar is 0.20). The 177 failed calls of its
 * 616 campaign runs, classified: half are ids the agent wrote for a screen it had not seen (most right after an okcode
 * in the same batch), then call shapes, wrong verbs, rows and columns, popups in the way. The answer to each says what
 * to send instead; a habit whose meaning is clear is taken as meant, and the guard judges what is acted on.
 * The habits taken as meant are in test/guard/action.test.ts ("button" for "id") and test/act/batch.test.ts (f4
 * after a focus); here, the answers that name what to send instead. Synthetic screens and views, no SAP data.
 */
describe("Web GUI: the verbs a grid and a field take, in the answer to a click", () => {
  test("a grid: the grid call; a field: focus or set", () => {
    expect(verbFor("GuiGridView", "wnd[0]/usr/cntlGRID1/shellcont/shell")).toBe('{"do":"grid","id":"cntlGRID1/shellcont/shell","how":"cell","row":0,"col":"<column id>"} for a cell ("how":"select" selects the row, "double" opens it)');
    expect(verbFor("GuiCTextField", "wnd[0]/usr/ctxtACGL_ITEM-HKONT[1,0]")).toBe('{"do":"focus","id":"ctxtACGL_ITEM-HKONT[1,0]"} to put the cursor in it, "set" to type into it');
  });
});

describe("Fiori: a popup in the way is named, with its buttons", () => {
  const VIEW = [
    "FIORI  Customer-manageLineItems  system S4H/300  user DIDRO_BENCH",
    "PAGE Manage Customer Line Items (#Customer-manageLineItems&/)",
    "(the page behind the popup: 44 lines, not repeated here; close the popup to work on it)",
    'POPUP ValueHelpDialog #valueHelpDialog "Journal Entry Date": "Journal Entry Date"',
    '  Title #valueHelpDialog-title "Journal Entry Date": "Define Conditions: Journal Entry Date"',
    '  P13nFilterPanel #filterPanel "Filter"',
    '    Button #__button24 "Add Condition"',
    '  Button #removeSelItems tooltip="Remove All"',
    '  AssociativeOverflowToolbar #valueHelpDialog-footer "Journal Entry Date":',
    '    Button #valueHelpDialog-ok "Journal Entry Date": "OK"',
    '    Button #cancel "Journal Entry Date": "Cancel"',
  ].join("\n");
  test("the popup on top, by its kind and title, and its last buttons with text", () => {
    expect(popupInTheWay(VIEW)).toBe('ValueHelpDialog "Journal Entry Date" is open (its buttons: #__button24 "Add Condition", #valueHelpDialog-ok "OK", #cancel "Cancel")');
  });
  test("a label written as an id that is the popup's title too: its buttons, title and toolbar are not taken for that control", () => {
    const close = closestFioriIds(viewHandles(VIEW), "Journal Entry Date");
    expect(close.join(" ")).not.toContain('"Journal Entry Date"');
    expect(noControl("Journal Entry Date", close).message).not.toMatch(/closest: (cancel|valueHelpDialog)/);
  });
  test("one field of that label beside the popup: that field first", () => {
    const close = closestFioriIds(viewHandles(`${VIEW}\n  DatePicker #postingDate "Journal Entry Date": ""`), "Journal Entry Date");
    expect(close[0]).toBe('postingDate (DatePicker "Journal Entry Date")');
  });
  test("two fields of that label: neither is said to be it", () => {
    const close = closestFioriIds(viewHandles(`${VIEW}\n  DatePicker #from "Journal Entry Date": ""\n  DatePicker #to "Journal Entry Date": ""`), "Journal Entry Date");
    expect(close.join(" ")).not.toContain('(DatePicker "Journal Entry Date")');
  });
  test("no popup in the view: nothing to name", () => {
    expect(popupInTheWay("FIORI  X\nPAGE Y\nButton #b \"Go\"")).toBeUndefined();
  });
});

describe("structuredContent: SAP_STRUCTURED=on only", () => {
  const VIEW = 'TRANSACTION VA02  PROGRAM SAPMV45A  SCREEN 4001  SYSTEM ABA (800)\nWINDOW wnd[0]  "Change Standard Order 4711"\nctxtVBAK-VBELN  field  Order = "4711"  (edit)\nsbar  status  S: Ready';
  const make = async (on: boolean, env: Record<string, string> = {}) => {
    const dir = tmp.sync("sap-structured-");
    const s = await setup(env, { structured: on, record: recorderOptionsFromEnv({ SAP_RECORD_DIR: dir }, "test") });
    s.surface.add({ id: "chrome:1", system: "ABA", client: "800", user: "DEMO", transaction: "VA02", title: "Change Standard Order 4711" }, { assess, view: VIEW });
    return s;
  };

  test("off: no structuredContent, no outputSchema; on: an outputSchema on the tools code reads", async () => {
    const off = await make(false, { SAP_WRITE: "confirm" });
    expect(JSON.stringify((await off.client.listTools()).tools)).not.toContain("outputSchema");
    expect((await off.call("sap_act", { do: "key", key: 0 })).structured).toBeUndefined();
    expect((await off.call("sap_sessions")).structured).toBeUndefined();
    const on = await make(true, { SAP_WRITE: "confirm" });
    const tools = (await on.client.listTools()).tools;
    expect(tools.filter((t) => t.outputSchema).map((t) => t.name).sort()).toEqual(["sap_act", "sap_record", "sap_replay", "sap_sessions"]);
    // The same list every time for one setting.
    expect(JSON.stringify((await on.client.listTools()).tools)).toBe(JSON.stringify(tools));
  });

  test("sap_act: ran, total, the screen and the status bar, no control list", async () => {
    const { call } = await make(true, { SAP_WRITE: "off" });
    const one = await call("sap_act", { do: "set", id: "ctxtVBAK-VBELN", value: "4711" });
    expect(one.structured).toEqual({ ran: 1, total: 1, screen: { transaction: "VA02", program: "SAPMV45A", number: "4001", title: "Change Standard Order 4711" }, status: { type: "S", text: "Ready" } });
    const batch = await call("sap_act", { actions: [{ do: "set", id: "ctxtVBAK-VBELN", value: "1" }, { do: "key", key: 0 }] });
    expect(batch.structured).toMatchObject({ ran: 2, total: 2, screen: { number: "4001" } });
    // Refused with writing off: an error, its text is the answer.
    expect((await call("sap_act", { do: "key", key: 11 })).error).toBe(true);
  });

  test("a batch that stops, and a write refused under confirm: why it stopped", async () => {
    const { surface, call } = await make(true, { SAP_WRITE: "confirm" });
    const s = surface.sessions[0]!;
    s.onAct = (a, x) => {
      if (a.do === "key" && a.key === 0) x.view = VIEW.replace("S: Ready", "E: Order 4799 does not exist");
    };
    // (After an error, a batch goes on into actions that only type into the screen: a key ends it.)
    const stopped = await call("sap_act", { actions: [{ do: "key", key: 0 }, { do: "key", key: 0 }] });
    expect(stopped.structured).toMatchObject({ ran: 1, total: 2, stopped: { why: "status" }, status: { type: "E" } });
    s.view = VIEW;
    delete s.onAct;
    // A refusal is an error: its text is the answer, and it names the action that did not run.
    const refused = await call("sap_act", { actions: [{ do: "set", id: "ctxtVBAK-VBELN", value: "1" }, { do: "key", key: 11 }] });
    expect(refused.error).toBe(true);
    expect(refused.text).toStartWith('Ran 1 of 2 actions. Stopped: action 2 ({"do":"key","key":11}) was refused');
  });

  test("sap_sessions and sap_record", async () => {
    const { call } = await make(true);
    expect((await call("sap_sessions")).structured).toEqual({ sessions: [{ n: 1, active: true, id: "chrome:1", surface: "webgui", system: "ABA", client: "800", user: "DEMO", transaction: "VA02", title: "Change Standard Order 4711", where: "fake chrome:1" }] });
    expect((await call("sap_record", { op: "status" })).structured).toEqual({ recording: false });
    await call("sap_record", { op: "start", name: "s" });
    await call("sap_act", { do: "okcode", value: "/nVA02" });
    expect((await call("sap_record", { op: "status" })).structured).toEqual({ recording: true, name: "s", steps: 1 });
    expect((await call("sap_record", { op: "stop" })).structured).toEqual({ recording: false });
    const replay = await call("sap_replay", { name: "s" });
    expect(replay.structured).toMatchObject({ steps: [{ n: 1, outcome: expect.any(String), failures: expect.any(Array) }], variables: {} });
    expect(typeof (replay.structured as { passed: boolean }).passed).toBe("boolean");
  });
});
