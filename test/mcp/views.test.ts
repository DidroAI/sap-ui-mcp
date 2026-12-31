/** What the tools answer with: the whole screen, the changes, one control, a range of rows. */
import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { policyFromEnv } from "../../src/guard/guard.js";
import { ActionError } from "../../src/core/types.js";
import { type ViewMode, WHOLE_SCREEN } from "../../src/view/views.js";
import { readRange as parseRows } from "../../src/core/reads.js";
import { createServer } from "../../src/mcp/server.js";
import { timeoutText } from "../../src/surfaces/sapgui/host.js";
import { maskerFromEnv, resetMasker } from "../../src/mask/mask.js";
import { type FakeSession, FakeSurface } from "../helpers/fakes.js";
import { FakeSe16n } from "../helpers/se16n-fake.js";

// A synthetic compact view: no SAP data.
const screen = (type = "", status = "") =>
  [
    "TRANSACTION ZT01  PROGRAM ZPROG  SCREEN 100  SYSTEM XYZ (100)",
    'WINDOW wnd[0]  "Synthetic Order: Initial Screen"',
    "okcd  command-field",
    "btn[3]  button  Back (F3)",
    "btn[15]  button  Exit (Shift+F3)",
    `ctxtZHDR-TYPE  field  Order Type = "${type}"  (edit)`,
    'ctxtZHDR-ORG  field  Sales Organization = "1000"  (edit)',
    'ctxtZHDR-CHAN  field  Distribution Channel = "10"  (edit)',
    ...(status ? [`sbar  status  ${status}`] : []),
    "mbar  menubar  Order {menu[0]}, Edit {menu[1]}, Goto {menu[2]}",
  ].join("\n");
const OVERVIEW = ["TRANSACTION ZT01  PROGRAM ZPROG  SCREEN 200  SYSTEM XYZ (100)", 'WINDOW wnd[0]  "Synthetic Order: Overview"', 'ctxtZHDR-TYPE  field  Order Type = "AB"  (read-only)'].join("\n");

async function setup(view?: ViewMode) {
  const surface = new FakeSurface("webgui");
  // The SDK line each action answers with is tested in server/server.test.ts; here, the views.
  const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off" }), surfaces: [surface], code: false, ...(view ? { view } : {}) });
  const client = new Client({ name: "test", version: "0" }, { capabilities: {} });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { type: string; text?: string }[] };
    return { error: r.isError === true, text: r.content.map((c) => c.text ?? `<${c.type}>`).join("\n") };
  };
  return { surface, call };
}

describe("sap_act answers with what changed", () => {
  test("the same screen with one field changed: the note, then that line", async () => {
    const { surface, call } = await setup();
    const s = surface.add({ id: "chrome:1", system: "XYZ", transaction: "ZT01" }, { view: screen(), onAct: (a, x) => void (x.view = screen(String(a.value))) });
    expect((await call("sap_look")).text).toBe(screen());
    const r = await call("sap_act", { action: { do: "set", id: "ctxtZHDR-TYPE", value: "AB" } });
    expect(r.text).toBe('did set\n\nCHANGED 1 of 9 lines on ZT01 · "Synthetic Order: Initial Screen" (same screen; every other line is unchanged):\n~ ctxtZHDR-TYPE  field  Order Type = "AB"  (edit)');
    // The next answer counts from that one.
    delete s.onAct;
    expect((await call("sap_act", { action: { do: "set", id: "ctxtZHDR-TYPE", value: "AB" } })).text).toBe("did set\n\nNO CHANGE on ZT01 · \"Synthetic Order: Initial Screen\" (9 lines, exactly as in your last view).");
  });
  test("a new screen is always whole", async () => {
    const { surface, call } = await setup();
    surface.add({ id: "chrome:1", system: "XYZ", transaction: "ZT01" }, { view: screen("AB"), onAct: (_a, x) => void (x.view = OVERVIEW) });
    await call("sap_look");
    expect((await call("sap_act", { action: { do: "key", key: 0 } })).text).toBe(`did key\n\n${WHOLE_SCREEN}\n${OVERVIEW}`);
  });
  test("the first action of a session, with no view given before, is whole", async () => {
    const { surface, call } = await setup();
    surface.add({ id: "chrome:1", system: "XYZ", transaction: "ZT01" }, { view: screen() });
    expect((await call("sap_act", { action: { do: "key", key: 0 } })).text).toBe(`did key\n\n${WHOLE_SCREEN}\n${screen()}`);
  });
  test("full: true on the action, or SAP_VIEW=full, gives the whole screen", async () => {
    const one = await setup();
    one.surface.add({ id: "chrome:1", system: "XYZ", transaction: "ZT01" }, { view: screen(), onAct: (a, x) => void (x.view = screen(String(a.value))) });
    await one.call("sap_look");
    expect((await one.call("sap_act", { action: { do: "set", id: "ctxtZHDR-TYPE", value: "AB" }, full: true })).text).toBe(`did set\n\n${WHOLE_SCREEN}\n${screen("AB")}`);
    const all = await setup("full");
    all.surface.add({ id: "chrome:1", system: "XYZ", transaction: "ZT01" }, { view: screen(), onAct: (a, x) => void (x.view = screen(String(a.value))) });
    await all.call("sap_look");
    expect((await all.call("sap_act", { action: { do: "set", id: "ctxtZHDR-TYPE", value: "AB" } })).text).toBe(`did set\n\n${WHOLE_SCREEN}\n${screen("AB")}`);
  });
});

describe("sap_look", () => {
  test("is the whole screen, even when nothing changed; diff: true gives the changes", async () => {
    const { surface, call } = await setup();
    const s = surface.add({ id: "chrome:1", system: "XYZ", transaction: "ZT01" }, { view: screen() });
    expect((await call("sap_look")).text).toBe(screen());
    expect((await call("sap_look")).text).toBe(screen());
    expect((await call("sap_look", { diff: true })).text).toBe('NO CHANGE on ZT01 · "Synthetic Order: Initial Screen" (9 lines, exactly as in your last view).');
    s.view = screen("", "E: Enter an order type");
    expect((await call("sap_look", { diff: true })).text).toBe('CHANGED 1 of 10 lines on ZT01 · "Synthetic Order: Initial Screen" (same screen; every other line is unchanged):\n+ sbar  status  E: Enter an order type');
  });
  test("full: true gives the full view, and later changes are counted from it", async () => {
    const { surface, call } = await setup();
    const s = surface.add({ id: "chrome:1", system: "XYZ", transaction: "ZT01" }, { view: screen() });
    expect((await call("sap_look", { full: true })).text).toBe(`FULL ${screen()}`);
    s.view = screen("AB");
    expect((await call("sap_look", { diff: true })).text).toContain('~ ctxtZHDR-TYPE  field  Order Type = "AB"  (edit)');
  });
  test("id and rows go to the surface, and leave what the agent holds of the screen alone", async () => {
    const { surface, call } = await setup();
    surface.add({ id: "chrome:1", system: "XYZ", transaction: "ZT01" }, { view: screen() });
    await call("sap_look");
    expect((await call("sap_look", { id: "cntlGRID1/shell" })).text).toBe("ONE cntlGRID1/shell");
    expect((await call("sap_look", { id: "cntlGRID1/shell", rows: "120-180" })).text).toBe("ONE cntlGRID1/shell rows 120-180");
    expect(surface.log.filter((l) => l.options).map((l) => l.options)).toEqual([
      { compact: true, id: "cntlGRID1/shell" },
      { compact: true, id: "cntlGRID1/shell", rows: { from: 120, to: 180 } },
    ]);
    expect((await call("sap_look", { diff: true })).text).toStartWith("NO CHANGE");
  });
  test("cols without rows reads the first rows; cols without an id is refused", async () => {
    const { surface, call } = await setup();
    surface.add({ id: "chrome:1", system: "XYZ", transaction: "ZT01" }, { view: screen() });
    await call("sap_look", { id: "cntlGRID1/shell", cols: "VBELN, NETWR" });
    expect(surface.log.filter((l) => l.options).map((l) => l.options)).toEqual([{ compact: true, id: "cntlGRID1/shell", rows: { from: 0, to: 49 }, cols: ["VBELN", "NETWR"] }]);
    // No id and no control with rows on the screen: the screen, with what to send (SAP-58).
    expect((await call("sap_look", { cols: "VBELN" })).text).toStartWith('"cols" reads a grid, table, tree or list, and this screen has none.');
  });
  test("rows without an id, or a range that is not one, is refused", async () => {
    const { surface, call } = await setup();
    surface.add({ id: "chrome:1", system: "XYZ", transaction: "ZT01" });
    expect((await call("sap_look", { rows: "0-9" })).text).toStartWith('"rows" reads a grid, table, tree or list, and this screen has none. The screen:\n\nSCREEN ZT01');
    expect((await call("sap_look", { id: "x", rows: "ten" })).text).toContain('"rows" is a range counted from 0');
    expect(parseRows("120-180")).toEqual({ from: 120, to: 180 });
    expect(parseRows(" 7 ")).toEqual({ from: 7, to: 7 });
    expect(parseRows("5 to 9")).toEqual({ from: 5, to: 9 });
    // Tolerant (SAP-58): a range backwards is turned round, a long one cut to 200 rows, each with a note.
    expect(parseRows("9-5")).toEqual({ from: 5, to: 9, note: '("rows" read as "5-9")' });
    expect(parseRows("0-250")).toEqual({ from: 0, to: 199, note: '("rows" cut to "0-199": a read takes 200 rows at most; "rows":"200-250" reads on)' });
    expect(parseRows("'3-4'")).toEqual({ from: 3, to: 4 });
  });
});

describe("an action that cannot run", () => {
  const missing = new ActionError('No control "ctxtZOLD" on this screen. Use an id from the screen you are on (it may have changed since your last look).');
  test("an id of an earlier screen: the error, then the screen the session is really on", async () => {
    const { surface, call } = await setup();
    const s = surface.add({ id: "chrome:1", system: "XYZ", transaction: "ZT01" }, { view: screen() });
    await call("sap_look");
    // The user, or SAP, moved the session on since.
    s.view = OVERVIEW;
    s.failAct = missing;
    const r = await call("sap_act", { action: { do: "set", id: "ctxtZOLD", value: "1" } });
    expect(r.error).toBe(true);
    expect(r.text).toBe(`${missing.message}\nThe screen is not as you last saw it:\n\n${OVERVIEW}`);
  });
  test("on the screen the agent already holds: the error and where the session is, in one line", async () => {
    const { surface, call } = await setup();
    surface.add({ id: "chrome:1", system: "XYZ", transaction: "ZT01" }, { view: screen(), failAct: missing });
    await call("sap_look");
    const r = await call("sap_act", { action: { do: "set", id: "ctxtZOLD", value: "1" } });
    expect(r.error).toBe(true);
    expect(r.text).toBe(`${missing.message}\nThe screen is as you last saw it: TRANSACTION ZT01  PROGRAM ZPROG  SCREEN 100  SYSTEM XYZ (100)  WINDOW wnd[0]  "Synthetic Order: Initial Screen"`);
  });
  test("any other failure comes with the screen too, when it can be read", async () => {
    const { surface, call } = await setup();
    const s = surface.add({ id: "chrome:1", system: "XYZ", transaction: "ZT01" }, { view: screen(), failAct: new Error("the step timed out") });
    await call("sap_look");
    const r = await call("sap_act", { action: { do: "key", key: 0 } });
    expect(r).toEqual({ error: true, text: 'the step timed out\nThe screen is as you last saw it: TRANSACTION ZT01  PROGRAM ZPROG  SCREEN 100  SYSTEM XYZ (100)  WINDOW wnd[0]  "Synthetic Order: Initial Screen"' });
    expect(s.info.id).toBe("chrome:1");
  });

  describe("what a driver throws that is not an Error", () => {
    /** sap_act alone, on a server of its own (polling fast); the views above have theirs. */
    async function setup() {
      const surface = new FakeSurface("webgui");
      const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off" }), surfaces: [surface], pollMs: 5 });
      const client = new Client({ name: "test", version: "0" });
      const [a, b] = InMemoryTransport.createLinkedPair();
      await Promise.all([server.connect(a), client.connect(b)]);
      const call = async (args: Record<string, unknown>) => {
        const r = (await client.callTool({ name: "sap_act", arguments: args })) as { isError?: boolean; content: { text?: string }[] };
        return { error: r.isError === true, text: r.content.map((c) => c.text ?? "").join("\n") };
      };
      return { surface, call };
    }

    // A driver or a browser library can throw something that is not an Error (a string): the agent reads what it said.
    for (const thrown of ["the tab crashed", { code: 42 }]) {
      test(`an action that throws ${JSON.stringify(thrown)}: the answer says it, not "undefined"`, async () => {
        const { surface, call } = await setup();
        surface.add({ id: "chrome:1", system: "ABA", client: "800", transaction: "VA03" }, { failAct: thrown as unknown as Error });
        const one = await call({ action: { do: "set", id: "ctxtA", value: "1" } });
        const batch = await call({ actions: [{ do: "set", id: "ctxtA", value: "1" }, { do: "set", id: "ctxtB", value: "2" }] });
        for (const r of [one, batch]) {
          expect(r.error).toBe(true);
          expect(r.text).not.toContain("undefined");
          if (typeof thrown === "string") expect(r.text).toContain(thrown);
        }
      });
    }
  });
});

describe("an action that ran, and the screen after it could not be read", () => {
  const LOST = new Error("The tab closed while it was read.\nCall log: ...");
  const SAVE = { do: "key", key: 11 };
  /** `reads`: how many reads after the act fail (all by default). Writes on, structured output on. */
  async function lost(reads = Number.POSITIVE_INFINITY, error = LOST) {
    const surface = new FakeSurface("webgui");
    const { server } = createServer({ policy: policyFromEnv({}), surfaces: [surface], code: false, structured: true, pollMs: 5 });
    const client = new Client({ name: "test", version: "0" }, { capabilities: {} });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text?: string }[]; structuredContent?: unknown };
      return { error: r.isError === true, text: r.content.map((c) => c.text ?? "").join("\n"), data: r.structuredContent };
    };
    let left = 0;
    const s: FakeSession = surface.add(
      { id: "chrome:1", system: "XYZ", transaction: "ZT01" },
      {
        view: screen(),
        assess: (x) => (x.do === "key" && x.key === 11 ? { risk: "commit", reason: "key 11: Save" } : { risk: "navigate", reason: x.do }),
        onAct: () => void (left = reads),
        failLook: () => (left-- > 0 ? error : undefined),
      },
    );
    await call("sap_look");
    return { surface, call, s };
  }

  test("a write: it ran and may have written, look before sending anything; no failure, and never the last screen as this one", async () => {
    const { surface, call } = await lost();
    const r = await call("sap_act", SAVE);
    const why = "it ran and may have written, but the screen after it could not be read (The tab closed while it was read), so whether it saved is not known. Look at the screen (sap_look) before you send anything: sent again, it may write twice";
    expect(r).toEqual({ error: false, text: `did key\nI${why.slice(1)}.`, data: { ran: 1, total: 1, stopped: { why: "unread", text: why }, screen: {} } });
    expect(surface.acts()).toHaveLength(1);
  });
  test("any other action: it ran", async () => {
    const { surface, call } = await lost();
    const r = await call("sap_act", { do: "key", key: 0 });
    expect(r.error).toBe(false);
    expect(r.text).toBe("did key\nIt ran, but the screen after it could not be read (The tab closed while it was read). Look at the screen (sap_look) before you send anything.");
    expect(surface.acts()).toHaveLength(1);
  });
  test("a read that fails once is read again: the answer is the screen", async () => {
    const { surface, call } = await lost(1);
    const r = await call("sap_act", SAVE);
    expect(r.error).toBe(false);
    expect(r.text).toStartWith("did key\n\nNO CHANGE on ZT01");
    expect(surface.acts()).toHaveLength(1);
  });
  test("SAP did not answer in time: not read a second time, and the reason comes without its own advice", async () => {
    const shown = { boxes: [{ title: "Export", text: "Replace the file?" }] };
    for (const [found, reason] of [
      [undefined, "SAP GUI did not answer within 60 s (a step still running, or a dialog box waiting for a person)"],
      [{ boxes: [] }, "SAP GUI did not answer within 60 s and shows no dialog box: a step may still be running"],
      [shown, 'SAP GUI did not answer within 60 s. It shows a dialog box "Export" (Replace the file?)'],
    ] as const) {
      const { surface, call } = await lost(undefined, new Error(timeoutText(60, found && { boxes: [...found.boxes] })));
      const r = await call("sap_act", SAVE);
      expect(r.text).toBe(`did key\nIt ran and may have written, but the screen after it could not be read (${reason}), so whether it saved is not known. Look at the screen (sap_look) before you send anything: sent again, it may write twice.`);
      expect(surface.log.slice(surface.log.findLastIndex((l) => l.op === "act")).filter((l) => l.op === "look")).toHaveLength(1);
    }
  });
  test("SAP did not answer the read of the session after the action: the screen is not read, which would wait as long again", async () => {
    const { surface, call, s } = await lost(0);
    s.onAct = () => void (s.broken = timeoutText(60, undefined));
    const r = await call("sap_act", SAVE);
    expect(r.error).toBe(false);
    expect(r.text).toStartWith("did key\nIt ran and may have written, but the screen after it could not be read (SAP GUI did not answer within 60 s");
    expect(surface.log.at(-1)?.op).toBe("act");
  });
  test("a change of a draft: it may have written, as the ledger counts it", async () => {
    for (const args of [{ do: "key", key: 0 }, { actions: [{ do: "key", key: 0 }] }]) {
      const { s, call } = await lost();
      s.assess = () => ({ risk: "navigate", reason: "a draft", changesDraft: true });
      expect((await call("sap_act", args)).text).toMatch(/it ran and may have written, but the screen after it could not be read/i);
    }
  });
  test("an action that failed is still a failure", async () => {
    const { s, call } = await lost();
    s.failAct = new ActionError("the step timed out");
    const r = await call("sap_act", SAVE);
    expect(r.error).toBe(true);
    expect(r.text).toStartWith("the step timed out\n");
    expect(r.text).not.toContain("It ran");
  });
});

/**
 * SAP-258: SAP was not on the agent's last view when its action ran: another client acted on the same tab (the test
 * runner, a second daemon, the user), or SAP finished the agent's own step after its answer. An action's answer is a
 * diff against what the agent saw; counted from there, a /n that dropped another client's entries in VA01 read "NO
 * CHANGE on SMEN". The answer says where the action ran, naming no cause, and gives the screen whole. Not after the
 * agent's own readTable: its answer named SE16N, where it left SAP (review of #357: "another program or person" was
 * said for it, the usual case).
 */
describe("SAP was not on the screen of the agent's last view (SAP-258)", () => {
  const SMEN = ["TRANSACTION SMEN  PROGRAM SAPLSMTR_NAVIGATION  SCREEN 100  SYSTEM XYZ (100)", 'WINDOW wnd[0]  "SAP Easy Access"', "okcd  command-field", "btn[3]  button  Back (F3)"].join("\n");
  const VA01 = ["TRANSACTION VA01  PROGRAM SAPMV45A  SCREEN 4001  SYSTEM XYZ (100)", 'WINDOW wnd[0]  "Create Standard Order: Overview"', "okcd  command-field", 'ctxtKUAGV-KUNNR  field  Sold-To Party = "1033"  (edit)'].join("\n");
  const ERE = `SAP was not on the screen you last saw: this action ran on VA01, program SAPMV45A, screen 4001 ("Create Standard Order: Overview").`;
  const tab = (surface: FakeSurface) => surface.add({ id: "chrome:1", system: "XYZ", transaction: "SMEN" }, { view: SMEN, onAct: (a, x) => void (x.view = a.value === "/n" ? SMEN : a.value === "/nVA01" ? VA01 : (x.view ?? SMEN)) });
  /** A second server (another client: the CLI daemon beside the test runner) on the same surface and so the same tab. */
  async function other(surface: FakeSurface) {
    const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off" }), surfaces: [surface], code: false });
    const client = new Client({ name: "other", version: "0" }, { capabilities: {} });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    return async (name: string, args: Record<string, unknown> = {}) => ((await client.callTool({ name, arguments: args })) as { content: { text?: string }[] }).content.map((c) => c.text ?? "").join("\n");
  }

  test("two clients on one tab: the action that left VA01 says where it ran and gives the screen whole, not NO CHANGE", async () => {
    const { surface, call } = await setup();
    tab(surface);
    expect((await call("sap_look")).text).toBe(SMEN);
    // The other client opens VA01 on the same tab.
    await (await other(surface))("sap_act", { do: "okcode", value: "/nVA01" });
    const r = await call("sap_act", { do: "okcode", value: "/n" });
    expect(r.text).not.toContain("NO CHANGE");
    expect(r.text).toBe(`did okcode\n${ERE}\n\n${WHOLE_SCREEN}\n${SMEN}`);
    // The next answer counts from that view again: nothing else changed.
    expect((await call("sap_act", { do: "okcode", value: "/n" })).text).toBe('did okcode\n\nNO CHANGE on SMEN · "SAP Easy Access" (4 lines, exactly as in your last view).');
  });

  test("a batch says it too, once, and gives the screen whole", async () => {
    const { surface, call } = await setup();
    const s = tab(surface);
    await call("sap_look");
    // A test run left VA01 with its entries (another process: no server of this agent saw it).
    s.view = VA01;
    const r = await call("sap_act", { actions: [{ do: "okcode", value: "/n" }] });
    expect(r.text).not.toContain("NO CHANGE");
    expect(r.text).toContain(`Ran 1 action.\n${ERE.replace("this action ran", "the batch began")}\n1. did okcode\n`);
    expect(r.text.endsWith(`${WHOLE_SCREEN}\n${SMEN}`)).toBe(true);
  });

  test("the screen as the agent last saw it: no such line, the answer counts from that view", async () => {
    const { surface, call } = await setup();
    tab(surface);
    await call("sap_look");
    // The other client only looks: nothing changed.
    await (await other(surface))("sap_look");
    expect((await call("sap_act", { do: "okcode", value: "/n" })).text).toBe('did okcode\n\nNO CHANGE on SMEN · "SAP Easy Access" (4 lines, exactly as in your last view).');
    expect((await call("sap_act", { actions: [{ do: "okcode", value: "/n" }] })).text).not.toContain("not on the screen you last saw");
  });

  test("SAP finished the agent's own step after its answer: the next action says where it ran, naming no cause", async () => {
    const SEL = ["TRANSACTION ZR01  PROGRAM ZREP  SCREEN 1000  SYSTEM XYZ (100)", 'WINDOW wnd[0]  "Synthetic Report"', "okcd  command-field", "btn[8]  button  Execute (F8)"].join("\n");
    const LIST = ["TRANSACTION ZR01  PROGRAM SAPMSSY0  SCREEN 120  SYSTEM XYZ (100)", 'WINDOW wnd[0]  "Synthetic Report: List"', "okcd  command-field", "usr  list  12 lines"].join("\n");
    const surface = new FakeSurface("webgui");
    const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off" }), surfaces: [surface], code: false, busyWaitMs: 50, pollMs: 5 });
    const client = new Client({ name: "test", version: "0" }, { capabilities: {} });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const call = async (args: Record<string, unknown>) => ((await client.callTool({ name: "sap_act", arguments: args })) as { content: { text?: string }[] }).content.map((c) => c.text ?? "").join("\n");
    const s = surface.add({ id: "chrome:1", system: "XYZ", transaction: "ZR01" }, { view: SEL, onAct: (x, t) => void (x.do === "key" && (t.view = `${SEL}\nNOTE SAP is still working on a step: this screen is from before it.`)) });
    expect(await call({ do: "key", key: "F8" })).toContain("NOTE SAP is still working");
    // SAP reaches the list after the answer.
    s.view = LIST;
    delete s.onAct;
    const r = await call({ do: "key", key: "Enter" });
    expect(r).toBe(`did key\nSAP was not on the screen you last saw: this action ran on ZR01, program SAPMSSY0, screen 120 ("Synthetic Report: List").\n\n${WHOLE_SCREEN}\n${LIST}`);
    expect(r).not.toContain("another program");
  });

  test("no view given before: nothing to compare, the screen whole as always", async () => {
    const { surface, call } = await setup();
    const s = tab(surface);
    s.view = VA01;
    expect((await call("sap_act", { do: "okcode", value: "/n" })).text).toBe(`did okcode\n\n${WHOLE_SCREEN}\n${SMEN}`);
  });
});

describe("after the agent's own readTable (review of #357)", () => {
  async function se16n() {
    const sap = new FakeSe16n();
    resetMasker();
    const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off" }), surfaces: [sap], pollMs: 5, code: false, mask: maskerFromEnv({}) });
    const client = new Client({ name: "test", version: "0" }, { capabilities: {} });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const call = async (name: string, args: Record<string, unknown> = {}) => ((await client.callTool({ name, arguments: args })) as { content: { text?: string }[] }).content.map((c) => c.text ?? "").join("\n");
    return { sap, call };
  }
  const read = { do: "readTable", table: "T001", where: { LAND1: "US" }, cols: "BUKRS" };

  test("the next action ran on SE16N, where readTable left SAP: its screen whole, no line that SAP was elsewhere", async () => {
    const { call } = await se16n();
    expect((await call("sap_look")).split("\n")[0]).toStartWith("TRANSACTION SMEN");
    expect((await call("sap_act", read)).split("\n")[0]).toBe("readTable T001 (SE16N, where LAND1=US): 3 rows match.");
    const r = await call("sap_act", { do: "okcode", value: "/n" });
    expect(r).not.toContain("not on the screen you last saw");
    expect(r).not.toContain("another program");
    expect(r).not.toContain("NO CHANGE");
    expect(r.split("\n").slice(0, 4)).toEqual(["okcode /n", "", WHOLE_SCREEN, expect.stringMatching(/^TRANSACTION SMEN /)]);
    // The view given counts from then on.
    expect(await call("sap_act", { do: "okcode", value: "/n" })).toContain("NO CHANGE on SMEN");
  });

  test("a batch after it, and a readTable that found no row: the same", async () => {
    const { call } = await se16n();
    await call("sap_look");
    await call("sap_act", read);
    const r = await call("sap_act", { actions: [{ do: "okcode", value: "/n" }] });
    expect(r.split("\n").slice(0, 2)).toEqual(["Ran 1 action.", "1. okcode /n"]);
    expect(r).toContain(`${WHOLE_SCREEN}\nTRANSACTION SMEN `);
    expect(await call("sap_act", { ...read, where: { LAND1: "ZZ" } })).toContain("0 rows match");
    expect((await call("sap_act", { do: "okcode", value: "/n" })).split("\n").slice(0, 3)).toEqual(["okcode /n", "", WHOLE_SCREEN]);
  });

  test("moved after the readTable by another client: said", async () => {
    const { sap, call } = await se16n();
    await call("sap_look");
    await call("sap_act", read);
    // Another client goes back to SE16N's selection screen behind the agent's back: neither its view nor readTable's list.
    sap.screen = "sel";
    const r = await call("sap_act", { do: "okcode", value: "/n" });
    expect(r).toContain("\nSAP was not on the screen you last saw: this action ran on SE16N, program SAPLSE16N, screen 100");
  });
});
