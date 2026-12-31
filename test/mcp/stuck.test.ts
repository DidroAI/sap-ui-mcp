/**
 * The tools on a session that does not come back (session/stuck.ts): sap_look, sap_act and sap_use answer as before twice,
 * and from the third such answer in a row on one screen, 15 s after the first, they start with a line that says so and
 * leaves the agent the choice (wait as long as the step may take and look once more, or stop and tell the user). In
 * the open-ended set of the M5 check, runs went on for 16 to 26 calls on such a tab: looks, full looks, the same
 * okcode with a longer "timeout", sap_use, and every answer said to look again.
 */
import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { TabFrozen } from "../../src/surfaces/browser/frozen.js";
import { policyFromEnv } from "../../src/guard/guard.js";
import type { Action, Assessment } from "../../src/core/types.js";
import { createServer } from "../../src/mcp/server.js";
import { STILL_WORKING } from "../../src/surfaces/webgui/index.js";
import { FakeSurface } from "../helpers/fakes.js";

const HEAD = "TRANSACTION SMEN  PROGRAM SAPLSMTR_NAVIGATION  SCREEN 100  SYSTEM S4H (300)";
const LIVE = `${HEAD}\nWINDOW wnd[0]  "SAP Easy Access"\nwnd[0]/tbar[0]/okcd  command-field`;
const LOCKED = `${LIVE}\n${STILL_WORKING}`;
const STOP = /^NOTE answer (\d+) in a row \((\d+) s\) that says /;

/** `minMs`: the least time from the first such answer to the one that starts with the line (15 s in the product). */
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
  test("looks: two as before, the third starts with the line; the screen below is the answer as it was", async () => {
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
    expect(third.text).toMatch(/^NOTE answer 3 in a row \(\d+ s\) that says SAP is still working on a step in this tab, on the same screen: looking again at once has not helped\. A long step \(a report\) may still end: wait about as long as it may take, then look once more; or stop working in this session and tell the user what you did and that the tab still waits for SAP: they wait for it, or reload the tab \(input not saved in it is lost\)\.\n/);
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

  test("an action that ran and whose screen could not be read, alone or in a batch, counts: the tab does not answer", async () => {
    for (const args of [{ do: "key", key: "Enter" }, { actions: [{ do: "key", key: "Enter" }, { do: "key", key: "F8" }] }]) {
      const { s, call, later } = await session();
      await call("sap_look");
      let gone = false;
      s.onAct = () => void (gone = true);
      s.failLook = () => (gone ? new TabFrozen(Date.now() - 30_000) : undefined);
      expect((await call("sap_act", args)).text).toContain("t ran, but the screen after it could not be read (The tab does not answer");
      await later();
      expect((await call("sap_look")).text).not.toMatch(STOP);
      await later();
      expect((await call("sap_look")).text).toMatch(STOP);
    }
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
  test("the third answer that says so starts with the line", async () => {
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
    expect(third.text).toMatch(/^NOTE answer 3 in a row \(\d+ s\) that says this tab does not answer: looking again at once has not helped\. SAP may still answer: wait a minute, then look once more; or stop working in this session and tell the user/);
    expect(third.text).toContain("\nThe tab does not answer (no answer for");
  });
});

// Review of #338: live reads of one control or by a query (the usual step after a report) did not end a row, since
// they give no view. A slow step much later then got "answer 3 in a row" on its first busy answer.
describe("a session that answers again ends the row, whatever the call read of it", () => {
  test("two busy answers, then reads by query and of one control, then a busy answer of a later step: no line", async () => {
    const { s, call, later } = await session();
    const live = `${LIVE}\nwnd[0]/usr/txtCOUNT  field  Hits = "1135"`;
    s.view = live;
    s.fullView = live;
    await call("sap_look");
    s.view = `${live}\n${STILL_WORKING}`;
    expect((await call("sap_look")).text).not.toMatch(STOP);
    await later();
    expect((await call("sap_look")).text).not.toMatch(STOP);
    s.view = live;
    const q = await call("sap_look", { query: "Hits" });
    expect(q.text).toContain("1135");
    await later();
    await later();
    s.view = `${live}\n${STILL_WORKING}`;
    const first = await call("sap_look");
    expect(first.text).toContain("NOTE SAP is still working on a step");
    expect(first.text).not.toMatch(STOP);
    // The same for a read of one control.
    await later();
    expect((await call("sap_look")).text).not.toMatch(STOP);
    s.view = live;
    expect((await call("sap_look", { id: "wnd[0]/usr/cntlGRID/shellcont/shell", rows: "0-5" })).text).toContain("ONE wnd[0]/usr/cntlGRID/shellcont/shell");
    await later();
    await later();
    s.view = `${live}\n${STILL_WORKING}`;
    expect((await call("sap_look")).text).not.toMatch(STOP);
  });

  test("a query on a page that is still locked counts: the screen it searched says so, also when its lines do not", async () => {
    const { s, call, later } = await session();
    await call("sap_look");
    s.view = LOCKED;
    expect((await call("sap_look")).text).not.toMatch(STOP);
    await later();
    const q = await call("sap_look", { query: "okcd" });
    expect(q.text).toContain("okcd");
    expect(q.text).not.toMatch(STOP);
    await later();
    expect((await call("sap_look")).text).toMatch(STOP);
  });
});

// Review of #338: the patterns were tested anywhere in the answer and the view. A field's value that reads like the
// server's words (a PO text, a customer name) made every answer on that screen, from the third on, start with the line.
describe("text of the SAP screen that reads like the server's words", () => {
  for (const words of ["SAP is still working on the last step", "The tab does not answer (no answer for 30 s)", "SAP GUI is still busy with the last step", "the screen could not be read (still loading?)"])
    test(`a live screen with the value "${words}": looks and actions answer as ever`, async () => {
      const { surface, s, call, later } = await session();
      s.view = `TRANSACTION VA03  PROGRAM SAPMV45A  SCREEN 4001  SYSTEM S4H (300)\nWINDOW wnd[0]  "Display Sales Order"\nwnd[0]/usr/txtVBAK-BSTKD  text  "${words}"  label "PO number"\nwnd[0]/sbar  status  S: ${words}`;
      s.fullView = s.view;
      s.actNote = () => `key Enter; S: ${words}`;
      for (let i = 0; i < 2; i++) {
        expect((await call("sap_look", { full: true })).text).not.toMatch(STOP);
        await later();
        const act = await call("sap_act", { do: "key", key: "Enter" });
        expect(act.error).toBe(false);
        expect(act.text).not.toMatch(STOP);
        await later();
      }
      expect((await call("sap_look")).text).not.toMatch(STOP);
      expect(surface.acts()).toHaveLength(2);
    });
});

// Review of #338: an action waits 15 s for SAP by itself, so a look, one action and the look its answer asks for are
// three answers over 15 s. The line may come on a step that ends a moment later: it must not say that nothing will.
describe("a step that is slow, not stuck", () => {
  test("look, an action that waits for SAP, look: the line leaves the choice, and the next look is the screen", async () => {
    const { s, call } = await session("webgui", 30);
    await call("sap_look");
    s.view = LOCKED;
    expect((await call("sap_look")).text).not.toMatch(STOP);
    const act = await call("sap_act", { do: "okcode", value: "/nVL06O" });
    expect(act.text).toStartWith("Not run: SAP is still working on a step sent before this action (waited 15 s). Look at the screen again in a moment (sap_look), then send it again");
    const third = await call("sap_look");
    const line = third.text.split("\n")[0] as string;
    expect(line).toMatch(STOP);
    expect(line).toContain("looking again at once has not helped. A long step (a report) may still end: wait about as long as it may take, then look once more; or stop working in this session and tell the user");
    expect(line).not.toMatch(/nothing changed|will not change|whatever the text|Go on only/);
    s.view = `${LIVE}\nwnd[0]/sbar  status  S: done`;
    const back = await call("sap_look");
    expect(back.text).not.toMatch(STOP);
    expect(back.text).toContain("S: done");
  });

  test("a page that moves on through screens that are not ready gets no line", async () => {
    const { s, call, later } = await session("fiori");
    const head = "FIORI  Shell-startWDA  system S4H/300  user DEMO";
    await call("sap_look");
    const views = [
      `${head}\nPAGE  (#Shell-startWDA)\nNOTE the page shows nothing yet: the app may still be loading, or it did not load. Look again in a few seconds; if it stays empty, ask the user to reload the tab.`,
      `${head}\nPAGE ZAPP (#Shell-startWDA)\nFRAME Web Dynpro app ZAPP: its frame has not loaded yet, so nothing of the app can be read. Look again in a few seconds; if it stays so, open the app again.`,
      `${head}\nPAGE ZAPP (#Shell-startWDA)\nFRAME Web Dynpro app ZAPP: see WEBDYNPRO FRAME below\nWEBDYNPRO FRAME (a Web Dynpro app inside the launchpad)\nWEBDYNPRO ZAPP  SYSTEM S4H (300)\nWINDOW main  "Orders"\nWD12  field  Order = ""\nNOTE SAP is still working on a step: this screen is from before it and will change. Look again in a moment, and act when the step has ended.`,
    ];
    for (const view of views) {
      s.view = view;
      s.fullView = view;
      const r = await call("sap_look", { full: true });
      expect(r.text).toContain(view.split("\n").at(-1) as string);
      expect(r.text).not.toMatch(STOP);
      await later();
    }
  });
});

// Review of #338: the session was looked up again after the call, by the reference the agent sent, outside the
// call's own error handling. A loose reference (a system) that fits several sessions by then threw, and the answer of
// a save that had run was replaced by "fits 2 sessions ... Name one by its number or id": sent again, it saved twice.
describe("the answer of a call that ran is the answer, whatever its reference names afterwards", () => {
  const assess = (a: Action): Assessment => (a.do === "key" && a.key === 11 ? { risk: "commit", reason: "key 11: Save" } : { risk: "navigate", reason: a.do });
  async function two(more: { actMs?: number } = {}) {
    const surface = new FakeSurface("webgui");
    surface.add({ id: "chrome:1", system: "ECC", client: "800", transaction: "SMEN" }, { view: "TRANSACTION SMEN  PROGRAM X  SCREEN 100  SYSTEM ECC (800)", assess });
    const saved: string[] = [];
    const b = surface.add(
      { id: "chrome:2", system: "S4H", client: "100", transaction: "VA01" },
      {
        view: 'TRANSACTION VA01  PROGRAM SAPMV45A  SCREEN 101  SYSTEM S4H (100)\nwnd[0]/usr/ctxtVBAK-AUART  ctxt  ""',
        assess,
        ...more,
        onAct: (a) => {
          if (a.do === "key" && a.key === 11) saved.push("order");
        },
        actNote: (a) => (a.do === "key" ? "key 11; S: Standard Order has been saved" : `set ${String(a.id)}`),
      },
    );
    const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "on" }), surfaces: [surface], pollMs: 1, busyWaitMs: 30, stuckMinMs: 40 });
    const client = new Client({ name: "test", version: "0" });
    const [x, y] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(x), client.connect(y)]);
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text?: string }[] };
      return { error: r.isError === true, text: r.content.map((c) => c.text ?? "").join("\n") };
    };
    const secondTab = () => surface.add({ id: "chrome:3", system: "S4H", client: "100", transaction: "SMEN" }, { view: "TRANSACTION SMEN  PROGRAM X  SCREEN 100  SYSTEM S4H (100)" });
    return { surface, b, saved, call, secondTab };
  }

  test("one save by the system's name, a second tab of that system open since the last list: saved once, and said", async () => {
    const { b, saved, call, secondTab } = await two();
    await call("sap_sessions");
    expect((await call("sap_look", { session: "S4H" })).error).toBe(false);
    secondTab();
    // The tab's driver is no longer on its session (its connection was renewed): the call lists the sessions again.
    b.valid = false;
    const r = await call("sap_act", { session: "S4H", do: "key", key: 11 });
    expect(r.error).toBe(false);
    expect(r.text).toStartWith("key 11; S: Standard Order has been saved");
    expect(saved).toHaveLength(1);
  });

  test("a batch that saves, with sap_sessions in the same turn: its answer, not an error that asks to send it again", async () => {
    const { saved, call, secondTab } = await two({ actMs: 40 });
    await call("sap_sessions");
    await call("sap_look", { session: "S4H" });
    const first = call("sap_act", { session: "S4H", actions: [{ do: "set", id: "ctxtVBAK-AUART", value: "OR" }, { do: "key", key: 11, unseen: true }] });
    await new Promise((r) => setTimeout(r, 15));
    secondTab();
    await call("sap_sessions");
    const r = await first;
    expect(r.error).toBe(false);
    expect(r.text).toStartWith("Ran 2 actions.");
    expect(r.text).toContain("Standard Order has been saved");
    expect(saved).toHaveLength(1);
  });

  test("the answers are counted on the session the call ran on: the other tab of the system is not held to them", async () => {
    const { surface, call, secondTab } = await two();
    const locked = (v: string) => `${v}\n${STILL_WORKING}`;
    await call("sap_sessions");
    await call("sap_look", { session: "S4H" });
    const s = surface.sessions[1]!;
    s.view = locked(s.view as string);
    // By the system's name while it names one session, then by its id: three answers on chrome:2.
    expect((await call("sap_look", { session: "S4H" })).text).not.toMatch(STOP);
    await new Promise((r) => setTimeout(r, 25));
    secondTab();
    await call("sap_sessions");
    expect((await call("sap_look", { session: "chrome:2" })).text).not.toMatch(STOP);
    await new Promise((r) => setTimeout(r, 25));
    expect((await call("sap_look", { session: "chrome:2" })).text).toMatch(STOP);
    // The other tab of the system answers: its first answer is its own.
    const other = await call("sap_look", { session: "chrome:3" });
    expect(other.error).toBe(false);
    expect(other.text).not.toMatch(STOP);
    // The loose name fits two sessions now: the call's own error, as on any call, and no count on either.
    const loose = await call("sap_look", { session: "S4H" });
    expect(loose.error).toBe(true);
    expect(loose.text).toContain('"S4H" fits 2 sessions');
    expect(loose.text).not.toMatch(STOP);
  });
});

describe("a new session asked for by the system's name (SAP GUI)", () => {
  test("the new session is not verified: the answer says so, and that /o was sent", async () => {
    const scopeWas = process.env.SAP_TEST_OPEN_LOCK_SCOPE;
    process.env.SAP_TEST_OPEN_LOCK_SCOPE = `${import.meta.path}:${process.pid}`;
    try {
      const surface = new FakeSurface("sapgui");
      surface.add({ id: "sapgui:/app/con[0]/ses[0]", system: "ECC", client: "800", transaction: "SMEN" }, { view: "TRANSACTION SMEN  SYSTEM ECC (800)" });
      surface.add(
        { id: "sapgui:/app/con[1]/ses[0]", system: "S4H", client: "100", transaction: "SMEN" },
        {
          view: "TRANSACTION SMEN  SYSTEM S4H (100)",
          // The new session opens on another transaction than the one asked for: not verified.
          onAct: () => {
            if (!surface.sessions.some((x) => x.info.id === "sapgui:/app/con[1]/ses[1]")) surface.add({ id: "sapgui:/app/con[1]/ses[1]", system: "S4H", client: "100", transaction: "SMEN" }, { view: "TRANSACTION SMEN  SYSTEM S4H (100)" });
          },
        },
      );
      const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off" }), surfaces: [surface], pollMs: 1 });
      const client = new Client({ name: "test", version: "0" });
      const [x, y] = InMemoryTransport.createLinkedPair();
      await Promise.all([server.connect(x), client.connect(y)]);
      await client.callTool({ name: "sap_sessions", arguments: {} });
      const r = (await client.callTool({ name: "sap_act", arguments: { session: "S4H", newSession: "MMBE" } })) as { content: { text?: string }[] };
      expect(surface.acts()).toEqual([{ do: "okcode", value: "/oMMBE" }]);
      expect(r.content[0]?.text).toContain("Could not verify a new session");
      expect(r.content[0]?.text).not.toContain("fits 2 sessions");
    } finally {
      if (scopeWas === undefined) delete process.env.SAP_TEST_OPEN_LOCK_SCOPE;
      else process.env.SAP_TEST_OPEN_LOCK_SCOPE = scopeWas;
    }
  });
});
