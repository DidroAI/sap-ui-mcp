/**
 * An action sent while the screen it would act on is not settled: SAP still working on a step sent before it (Web
 * GUI locks the page until its answer is drawn), or SAP's answer to such a step lost on the connection (DIAG). The
 * guard judges the screen the action acts on, nothing may wait between that judgement and the act, and an action
 * that does not write waits for SAP rather than being refused. One action and a batch alike. Synthetic screens.
 */
import { describe, expect, setSystemTime, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { lostAnswer } from "../../src/act/batch.js";
import { policyFromEnv } from "../../src/guard/guard.js";
import { type Action, ActionError, type Assessment, type Driver, type SessionInfo, type Surface } from "../../src/core/types.js";
import { parseTest } from "../../src/view/format.js";
import { recorderOptionsFromEnv } from "../../src/record/recorder.js";
import { createServer } from "../../src/mcp/server.js";
import { idItem, message, windowStart } from "../surfaces/diag/decoder/build.js";
import { fakeDriver, screen as diagScreen, win } from "../surfaces/diag/fake-driver.js";
import { tempDirs } from "../helpers/tmp.js";

const tmp = tempDirs();

describe("an action sent while SAP is still working on a step before it", () => {
  const head = (n: string) => `TRANSACTION ZA02  PROGRAM SAPMZA02  SCREEN ${n}  SYSTEM ABA (800)`;
  const LIST = [head("200"), 'WINDOW wnd[0]  "Change Order: Overview"', "wnd[0]/tbar[0]/okcd  command-field", "wnd[0]/tbar[1]/btn[8]  button  Execute (F8)"].join("\n");
  const CHECK = [head("300"), 'WINDOW wnd[0]  "Change Order: Check"', "wnd[0]/tbar[0]/okcd  command-field", "wnd[0]/tbar[1]/btn[8]  button  Post (F8)"].join("\n");
  const NOTE = "NOTE SAP is still working on a step (Web GUI has locked the page until its answer is drawn): this screen is from before that step and will change.";
  const F8 = { do: "key", key: 8 };
  const POST_REFUSED = "this action may write to SAP (key 8: Post) and writes are off.";

  /** A Web GUI tab where a step sent before the action still runs: `busy` more reads show the page locked on LIST, then `next`. */
  class Working implements Surface {
    readonly name = "webgui" as const;
    info: SessionInfo = { id: "fake:1", surface: "webgui", system: "ABA", client: "800", where: "fake", transaction: "ZA02", title: "Change Order" };
    busy = 3;
    next = CHECK;
    /** Seconds each read takes, on the clock settled() reads (setSystemTime). */
    slow = 0;
    posted = false;
    acts: string[] = [];
    looks = 0;
    /** Actions judged while the page was still locked. */
    judgedLocked = 0;
    /** SAP locks the page again right after the guard's assess number `at` (from 1): `busy` reads, then `next`. */
    relock: { at: number; busy: number; next: string } | undefined;
    assessed = 0;
    /** `act` waits a lock out, as Web GUI's wake() does one under 1 s, instead of refusing it. */
    waitsOut = false;
    private shown = () => (this.busy > 0 ? `${LIST}\n${NOTE}` : this.next);
    driver(): Driver {
      const self = this;
      return {
        get info() {
          return self.info;
        },
        refresh: async () => ({ ...self.info }),
        valid: async () => true,
        look: async () => {
          const v = self.shown();
          self.looks++;
          if (self.slow) setSystemTime(new Date(Date.now() + self.slow * 1000));
          if (self.busy > 0) self.busy--;
          return v;
        },
        assess: async (a: Action): Promise<Assessment> => {
          const v = self.shown();
          if (self.busy > 0) self.judgedLocked++;
          if (self.relock?.at === ++self.assessed) {
            ({ busy: self.busy, next: self.next } = self.relock);
            self.relock = undefined;
          }
          return a.do === "key" && a.key === 8 && v.includes("Post (F8)") ? { risk: "commit", reason: "key 8: Post" } : { risk: "navigate", reason: a.do };
        },
        // As Web GUI's wake(): an action sent while the page stays locked is not sent.
        act: async (a: Action) => {
          if (self.waitsOut) self.busy = 0;
          if (self.busy > 0) throw new ActionError("SAP is still working on the step before this one, so nothing was done.");
          self.acts.push(`${a.do} ${a.key ?? ""}`.trim());
          if (a.do === "key" && a.key === 8 && self.shown().includes("Post (F8)")) self.posted = true;
          return "key F8";
        },
        screenshot: async () => Buffer.from(""),
        close: async () => {},
      };
    }
    async discover() {
      return [{ ...this.info }];
    }
    async open() {
      return this.driver();
    }
    async doctor() {
      return [];
    }
  }

  /** `record: true`: every action is recorded from the first one on (SAP_RECORD=on). */
  async function working(env: Record<string, string> = {}, record = false) {
    const sap = new Working();
    const dir = await tmp("sapbusy-");
    const { server } = createServer({
      recordTools: true,
      policy: policyFromEnv({ SAP_WRITE: "off", ...env }),
      surfaces: [sap],
      record: recorderOptionsFromEnv({ SAP_RECORD_DIR: dir, SAP_RECORD: record ? "on" : "off" }, "test"),
      pollMs: 5,
    });
    const client = new Client({ name: "test", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text?: string }[] };
      return { error: r.isError === true, text: r.content.map((c) => c.text ?? "").join("\n") };
    };
    return { sap, dir, call, batch: (actions: unknown[]) => call("sap_act", { actions }), act: (action: Record<string, unknown>) => call("sap_act", action) };
  }

  test("writes off: the first action is judged on the screen it acts on, not the one from before the step", async () => {
    // Judged on the locked page, F8 is Execute; SAP then draws the screen where F8 is Post.
    const { sap, batch } = await working();
    const r = await batch([F8]);
    expect(r.error).toBe(true);
    expect(r.text.split("\n")[0]).toStartWith(`Ran 0 of 1 actions. Stopped: action 1 ({"do":"key","key":8}) was refused: ${POST_REFUSED}`);
    expect(sap.posted).toBe(false);
    expect(sap.acts).toEqual([]);
    expect(sap.judgedLocked).toBe(0);
  });

  test("an action that does not write runs once SAP is done: the batch waits, it does not refuse", async () => {
    const { sap, batch } = await working();
    sap.next = LIST.replace("SCREEN 200", "SCREEN 210");
    const r = await batch([F8]);
    expect(r.error).toBe(false);
    expect(r.text.split("\n")[0]).toBe("Ran 1 action.");
    expect(sap.acts).toEqual(["key 8"]);
    expect(sap.judgedLocked).toBe(0);
  });

  test("still working when the wait is over: nothing runs, and the answer says to look again", async () => {
    const { sap, batch } = await working();
    sap.busy = 1000;
    sap.slow = 4;
    try {
      const r = await batch([F8, { do: "okcode", value: "/nZA03" }]);
      expect(r.error).toBe(false);
      expect(r.text.split("\n")[0]).toBe(
        'Ran 0 of 2 actions. Stopped: action 1 ({"do":"key","key":8}) did not run: SAP is still working on a step sent before it (waited 15 s). Look at the screen again in a moment (sap_look), then send the actions; if it stays busy, the session may have lost its connection to SAP: ask the user to check it. Actions 1 to 2 did not run.',
      );
      expect(r.text).toContain("NOTE SAP is still working on a step");
      expect(sap.acts).toEqual([]);
      expect(sap.judgedLocked).toBe(0);
    } finally {
      setSystemTime();
    }
  });

  test("writes on: a write on the screen SAP drew after the one the agent saw stops as unseen", async () => {
    const { sap, call, batch } = await working({ SAP_WRITE: "on" });
    sap.busy = 4;
    // The agent is shown the locked page (LIST); SAP then draws CHECK, where F8 posts.
    expect((await call("sap_look")).text).toContain("NOTE SAP is still working");
    const r = await batch([F8]);
    expect(r.error).toBe(false);
    expect(r.text.split("\n")[0]).toStartWith('Ran 0 of 1 actions. Stopped: action 1 ({"do":"key","key":8}) did not run: it may write, on a screen you have not seen in this batch (ZA02, program SAPMZA02, screen 300');
    expect(sap.posted).toBe(false);
    expect(sap.acts).toEqual([]);
  });

  test("a first action refused: the screen it was judged on is the one in the answer, read once", async () => {
    const { sap, batch } = await working();
    sap.busy = 0;
    const r = await batch([F8]);
    expect(r.error).toBe(true);
    expect(r.text).toContain(`was refused: ${POST_REFUSED}`);
    expect(r.text).toContain("Post (F8)");
    expect(sap.looks).toBe(1);
  });

  describe("one action, not a batch", () => {
    test("writes off: judged on the screen it acts on, refused by the guard (not by the page's lock)", async () => {
      const { sap, act } = await working();
      const r = await act(F8);
      expect(r.error).toBe(true);
      expect(r.text.split("\n")[0]).toStartWith(`Refused: ${POST_REFUSED}`);
      expect(sap.posted).toBe(false);
      expect(sap.acts).toEqual([]);
      expect(sap.judgedLocked).toBe(0);
    });

    test("recording on (SAP_RECORD=on): the recorder's read of the screen does not wait between the guard and the act", async () => {
      // Before: judged on the locked LIST as Execute, the recorder waited for CHECK, and F8 ran there as Post.
      const { sap, act } = await working({}, true);
      const r = await act(F8);
      expect(r.error).toBe(true);
      expect(r.text.split("\n")[0]).toStartWith(`Refused: ${POST_REFUSED}`);
      expect(sap.posted).toBe(false);
      expect(sap.acts).toEqual([]);
      expect(sap.judgedLocked).toBe(0);
    });

    test("recording started with sap_record: the same", async () => {
      const { sap, call, act } = await working();
      sap.busy = 0;
      sap.next = LIST;
      expect((await call("sap_record", { op: "start", name: "busy" })).error).toBe(false);
      sap.busy = 3;
      sap.next = CHECK;
      const r = await act(F8);
      expect(r.error).toBe(true);
      expect(r.text.split("\n")[0]).toStartWith(`Refused: ${POST_REFUSED}`);
      expect(sap.posted).toBe(false);
      expect(sap.judgedLocked).toBe(0);
    });

    test("an action that does not write waits for SAP, then runs and is recorded", async () => {
      const { sap, dir, act } = await working({}, true);
      sap.next = LIST.replace("SCREEN 200", "SCREEN 210");
      const r = await act(F8);
      expect(r.error).toBe(false);
      expect(sap.acts).toEqual(["key 8"]);
      expect(sap.judgedLocked).toBe(0);
      // The step is recorded as done on the screen it was judged on.
      const [file] = (await readdir(dir)).filter((f) => f.endsWith(".saptest.json"));
      const t = parseTest(await readFile(join(dir, String(file)), "utf8"));
      expect(t.steps.map((s) => s.on?.screen)).toEqual(["210"]);
    });

    test("writes on: a write on another screen than the one the agent saw does not run", async () => {
      const { sap, call, act } = await working({ SAP_WRITE: "on" });
      sap.busy = 4;
      expect((await call("sap_look")).text).toContain("NOTE SAP is still working");
      const looks = sap.looks;
      const r = await act(F8);
      expect(r.error).toBe(true);
      expect(r.text.split("\n")[0]).toStartWith("Not run: it may write, and SAP is not on the screen you last saw: it is now ZA02, program SAPMZA02, screen 300");
      expect(sap.posted).toBe(false);
      // The screen judged is the one compared: not read again.
      expect(sap.looks - looks).toBe(4);
    });

    test("still working when the wait is over: nothing runs, and the answer says to look again", async () => {
      const { sap, act } = await working({}, true);
      sap.busy = 1000;
      sap.slow = 4;
      try {
        const r = await act(F8);
        expect(r.error).toBe(true);
        expect(r.text.split("\n")[0]).toBe(
          "Not run: SAP is still working on a step sent before this action (waited 15 s). Look at the screen again in a moment (sap_look), then send it again; if it stays busy, the session may have lost its connection to SAP: ask the user to check it.",
        );
        expect(r.text).toContain("NOTE SAP is still working on a step");
        expect(sap.acts).toEqual([]);
        expect(sap.judgedLocked).toBe(0);
      } finally {
        setSystemTime();
      }
    });
  });

  describe("SAP locks the page again after the guard's judgement (nothing may wait between judgement and act)", () => {
    const MOVED = "the screen changed after it was judged: it is now ZA02, program SAPMZA02, screen 300";
    const AGAIN = "SAP began working again after it was judged";
    for (const how of ["SAP_RECORD=on", "sap_record"] as const) {
      test(`one action, recording (${how}): the recorder's wait does not let F8, judged as Execute, run as Post`, async () => {
        const { sap, call, act } = await working({}, how === "SAP_RECORD=on");
        sap.busy = 0;
        sap.next = LIST;
        if (how === "sap_record") expect((await call("sap_record", { op: "start", name: "relock" })).error).toBe(false);
        sap.relock = { at: 1, busy: 6, next: CHECK };
        const r = await act(F8);
        expect(r.error).toBe(true);
        expect(r.text.split("\n")[0]).toBe(`Not run: ${MOVED} ("Change Order: Check"). Read the screen below; send it again only if it is still what you want here.`);
        expect(r.text).toContain("Post (F8)");
        expect(sap.posted).toBe(false);
        expect(sap.acts).toEqual([]);
      });

      test(`a batch [F8], recording (${how}): the same, and the batch ends there`, async () => {
        const { sap, call, batch } = await working({}, how === "SAP_RECORD=on");
        sap.busy = 0;
        sap.next = LIST;
        if (how === "sap_record") expect((await call("sap_record", { op: "start", name: "relock" })).error).toBe(false);
        sap.relock = { at: 1, busy: 6, next: CHECK };
        const r = await batch([F8, { do: "okcode", value: "/nZA03" }]);
        expect(r.text.split("\n")[0]).toStartWith(`Ran 0 of 2 actions. Stopped: action 1 ({"do":"key","key":8}) did not run: ${MOVED}`);
        expect(r.text.split("\n")[0]).toEndWith("Actions 1 to 2 did not run.");
        expect(r.text).toContain("Post (F8)");
        expect(sap.posted).toBe(false);
        expect(sap.acts).toEqual([]);
      });
    }

    // The same dynpro back with another title and toolbar, or one popup in place of another: not where it is, the view is compared.
    const SAME_DYNPRO_POST = [head("200"), 'WINDOW wnd[0]  "Change Order: Check"', "wnd[0]/tbar[0]/okcd  command-field", "wnd[0]/tbar[1]/btn[8]  button  Post (F8)"].join("\n");
    const popup = (title: string, f8: string) => [head("200"), 'WINDOW wnd[0]  "Change Order: Overview"', `WINDOW wnd[1]  "${title}"`, `wnd[1]/tbar[0]/btn[8]  button  ${f8}`].join("\n");
    const POP_INFO = popup("Information", "Continue (F8)");
    const POP_POST = popup("Post document?", "Post (F8)");
    for (const [name, from, to, at] of [
      ["the same dynpro with another title and F8 = Post", LIST, SAME_DYNPRO_POST, 'it is now ZA02, program SAPMZA02, screen 200 ("Change Order: Check")'],
      ["one popup in place of another, as many popups", POP_INFO, POP_POST, 'it is now ZA02, program SAPMZA02, screen 200 ("Post document?")'],
    ] as const) {
      for (const how of ["SAP_RECORD=on", "sap_record"] as const) {
        test(`${name}, recording (${how}): one action and a batch are not run`, async () => {
          const { sap, call, act, batch } = await working({}, how === "SAP_RECORD=on");
          sap.busy = 0;
          sap.next = from;
          if (how === "sap_record") expect((await call("sap_record", { op: "start", name: "relock" })).error).toBe(false);
          sap.relock = { at: 1, busy: 4, next: to };
          const r = await act(F8);
          expect(r.error).toBe(true);
          expect(r.text.split("\n")[0]).toBe(`Not run: the screen changed after it was judged: ${at}. Read the screen below; send it again only if it is still what you want here.`);
          expect(sap.posted).toBe(false);
          sap.busy = 0;
          sap.next = from;
          sap.relock = { at: 2, busy: 4, next: to };
          const b = await batch([F8]);
          expect(b.text.split("\n")[0]).toStartWith(`Ran 0 of 1 actions. Stopped: action 1 ({"do":"key","key":8}) did not run: the screen changed after it was judged: ${at}`);
          expect(sap.posted).toBe(false);
          expect(sap.acts).toEqual([]);
        });
      }
    }

    test("a batch's second action, recording on: judged after the first, it does not run on the screen SAP draws next", async () => {
      const { sap, batch } = await working({}, true);
      sap.busy = 0;
      sap.next = LIST;
      sap.relock = { at: 2, busy: 6, next: CHECK };
      const r = await batch([{ do: "set", id: "wnd[0]/usr/txtF1", value: "x" }, F8]);
      expect(r.text.split("\n")[0]).toStartWith(`Ran 1 of 2 actions. Stopped: action 2 ({"do":"key","key":8}) did not run: ${MOVED}`);
      expect(sap.posted).toBe(false);
      expect(sap.acts).toEqual(["set"]);
    });

    // The page redrawn on the same screen between the judgement and the act (a Fiori object page after a field was typed).
    const REDRAWN = `${LIST}\nwnd[0]/usr/txtF2  field  Note = ""  (edit)`;
    test("a set on the same screen redrawn after its judgement is judged again and runs; the batch goes on", async () => {
      for (const record of [false, true]) {
        const { sap, batch } = await working({}, record);
        sap.busy = 0;
        sap.next = LIST;
        sap.relock = { at: 2, busy: 0, next: REDRAWN };
        const r = await batch([{ do: "set", id: "wnd[0]/usr/txtF1", value: "x" }, { do: "set", id: "wnd[0]/usr/txtF1", value: "y" }, { do: "check", id: "wnd[0]/usr/chkF3", value: true }]);
        expect(r.text.split("\n")[0]).toBe("Ran 3 actions.");
        expect(sap.acts).toEqual(["set", "set", "check"]);
        // Judged twice: on the screen before the redraw, then on the redrawn one it acted on.
        expect(sap.assessed).toBe(4);
      }
    });
    test("not judged again: a key (what it does depends on the screen), or a set when the screen is another one", async () => {
      for (const env of [{}, { SAP_WRITE: "on" }]) {
        const { sap, batch } = await working(env);
        sap.busy = 0;
        sap.next = LIST;
        sap.relock = { at: 2, busy: 0, next: REDRAWN };
        const r = await batch([{ do: "set", id: "wnd[0]/usr/txtF1", value: "x" }, F8]);
        expect(r.text.split("\n")[0]).toStartWith('Ran 1 of 2 actions. Stopped: action 2 ({"do":"key","key":8}) did not run: the screen changed after it was judged');
        expect(sap.acts).toEqual(["set"]);
        const o = await working(env);
        o.sap.busy = 0;
        o.sap.next = LIST;
        o.sap.relock = { at: 2, busy: 0, next: CHECK };
        const r2 = await o.batch([{ do: "set", id: "wnd[0]/usr/txtF1", value: "x" }, { do: "set", id: "wnd[0]/usr/txtF1", value: "y" }]);
        expect(r2.text.split("\n")[0]).toStartWith(`Ran 1 of 2 actions. Stopped: action 2 ({"do":"set","id":"wnd[0]/usr/txtF1","value":"y"}) did not run: ${MOVED}`);
        expect(o.sap.acts).toEqual(["set"]);
        expect(o.sap.posted).toBe(false);
      }
    });
    test("not judged again: the page changed only by a status SAP shows late (a warning the agent has not read)", async () => {
      for (const env of [{}, { SAP_WRITE: "on" }]) {
        const { sap, batch } = await working(env);
        sap.busy = 0;
        sap.next = LIST;
        sap.relock = { at: 2, busy: 0, next: `${LIST}\nwnd[0]/sbar  status  W: Delivery date in the past` };
        const r = await batch([{ do: "set", id: "wnd[0]/usr/txtF1", value: "x" }, { do: "set", id: "wnd[0]/usr/txtF1", value: "y" }, { do: "key", key: 11 }]);
        expect(r.text.split("\n")[0]).toStartWith('Ran 1 of 3 actions. Stopped: action 2 ({"do":"set","id":"wnd[0]/usr/txtF1","value":"y"}) did not run: the screen changed after it was judged');
        expect(r.text).toContain("W: Delivery date in the past");
        expect(sap.acts).toEqual(["set"]);
        expect(sap.assessed).toBe(2);
      }
    });
    test("not run when judged again: the page shows a late status by the time of the second judgement, or the action may write", async () => {
      // A warning drawn between the act's read and the second judgement's.
      {
        const { sap, batch } = await working({ SAP_WRITE: "on" });
        sap.busy = 0;
        sap.next = LIST;
        sap.relock = { at: 2, busy: 0, next: REDRAWN };
        const orig = sap.driver.bind(sap);
        let late = false;
        sap.driver = () => {
          const d = orig();
          const look = d.look;
          return { ...d, info: d.info, look: async (o?: unknown) => { const v = await look(o as never); if (sap.assessed === 2 && !late) { late = true; sap.next = `${REDRAWN}\nwnd[0]/sbar  status  W: Delivery date in the past`; } return v; } };
        };
        const r = await batch([{ do: "set", id: "wnd[0]/usr/txtF1", value: "x" }, { do: "set", id: "wnd[0]/usr/txtF1", value: "y" }, { do: "key", key: 11 }]);
        expect(r.text.split("\n")[0]).toStartWith('Ran 1 of 3 actions. Stopped: action 2 ({"do":"set","id":"wnd[0]/usr/txtF1","value":"y"}) did not run: the screen changed after it was judged');
        expect(sap.acts).toEqual(["set"]);
        expect(sap.assessed).toBe(3);
      }
      // A set judged a write (writes on) is not judged again: it stops as before.
      {
        const { sap, batch } = await working({ SAP_WRITE: "on" });
        sap.busy = 0;
        sap.next = LIST;
        sap.relock = { at: 2, busy: 0, next: REDRAWN };
        const orig = sap.driver.bind(sap);
        sap.driver = () => {
          const d = orig();
          const assess = d.assess;
          return { ...d, info: d.info, assess: async (a: Action) => { const r = await assess(a); return sap.assessed >= 2 ? { risk: "commit", reason: "a field that posts" } : r; } };
        };
        const r = await batch([{ do: "set", id: "wnd[0]/usr/txtF1", value: "x" }, { do: "set", id: "wnd[0]/usr/txtF1", value: "y", unseen: true }]);
        expect(r.text.split("\n")[0]).toStartWith('Ran 1 of 2 actions. Stopped: action 2 ({"do":"set","id":"wnd[0]/usr/txtF1","value":"y"}) did not run: the screen changed after it was judged');
        expect(sap.acts).toEqual(["set"]);
        expect(sap.assessed).toBe(2);
      }
    });
    test("judged again with another verdict (now a write, or another risk): it does not run, writes off or on", async () => {
      for (const [env, risk] of [[{}, "commit"], [{ SAP_WRITE: "on" }, "commit"], [{ SAP_WRITE: "on" }, "read"]] as const) {
        const { sap, batch, act } = await working(env);
        sap.busy = 0;
        sap.next = LIST;
        sap.relock = { at: 2, busy: 0, next: REDRAWN };
        const orig = sap.driver.bind(sap);
        // On the redrawn page, the field's judgement is another one (it now triggers a function code, say).
        sap.driver = () => {
          const d = orig();
          const assess = d.assess;
          return { ...d, info: d.info, assess: async (a: Action) => { const r = await assess(a); return sap.assessed === 3 ? { risk, reason: "redrawn" } : r; } };
        };
        const r = await batch([{ do: "set", id: "wnd[0]/usr/txtF1", value: "x" }, { do: "set", id: "wnd[0]/usr/txtF1", value: "y" }]);
        expect(r.text.split("\n")[0]).toStartWith('Ran 1 of 2 actions. Stopped: action 2 ({"do":"set","id":"wnd[0]/usr/txtF1","value":"y"}) did not run: the screen changed after it was judged');
        expect(sap.acts).toEqual(["set"]);
        expect(sap.assessed).toBe(3);
        expect(sap.posted).toBe(false);
        // Writes off: the refusal the agent never saw does not make its first one short.
        if (!("SAP_WRITE" in env)) {
          sap.driver = orig;
          sap.next = CHECK;
          const fresh = await working(env);
          fresh.sap.busy = 0;
          const first = await fresh.act({ do: "key", key: 8 });
          const f8 = await act({ do: "key", key: 8 });
          expect(f8.error).toBe(true);
          expect(f8.text.split("\n")[0]).toContain("writes are off");
          expect(f8.text.split("\n")[0]).toBe(first.text.split("\n")[0]);
        }
      }
    });
    test("judged again, the page redrawn once more: it stops then, with the screen", async () => {
      const { sap, batch } = await working();
      sap.busy = 0;
      sap.next = LIST;
      sap.relock = { at: 2, busy: 0, next: REDRAWN };
      const orig = sap.driver.bind(sap);
      // The second judgement of action 2 (assess 3) is followed by another redraw.
      sap.driver = () => {
        const d = orig();
        const assess = d.assess;
        return { ...d, info: d.info, assess: async (a: Action) => { const r = await assess(a); if (sap.assessed === 3) sap.next = `${REDRAWN}\nwnd[0]/usr/txtF4  field  More = ""  (edit)`; return r; } };
      };
      const r = await batch([{ do: "set", id: "wnd[0]/usr/txtF1", value: "x" }, { do: "set", id: "wnd[0]/usr/txtF1", value: "y" }]);
      expect(r.text.split("\n")[0]).toStartWith('Ran 1 of 2 actions. Stopped: action 2 ({"do":"set","id":"wnd[0]/usr/txtF1","value":"y"}) did not run: the screen changed after it was judged');
      expect(sap.acts).toEqual(["set"]);
    });

    test("recording off, a lock under 1 s right after the settle that the act would wait out (V9): not run", async () => {
      const { sap, act, batch } = await working();
      sap.busy = 0;
      sap.next = LIST;
      sap.waitsOut = true;
      sap.relock = { at: 1, busy: 2, next: CHECK };
      const r = await act(F8);
      expect(r.error).toBe(true);
      expect(r.text.split("\n")[0]).toBe(`Not run: ${AGAIN}, so the screen it would act on is not known yet. Look at the screen again in a moment (sap_look), then send it again.`);
      expect(sap.posted).toBe(false);
      sap.busy = 0;
      sap.next = LIST;
      sap.relock = { at: 2, busy: 2, next: CHECK };
      const b = await batch([F8]);
      expect(b.text.split("\n")[0]).toStartWith(`Ran 0 of 1 actions. Stopped: action 1 ({"do":"key","key":8}) did not run: ${AGAIN}`);
      expect(sap.posted).toBe(false);
      expect(sap.acts).toEqual([]);
    });

    test("nothing moved: the action runs (one look more, without waiting, right before it)", async () => {
      const { sap, act } = await working({}, true);
      sap.busy = 0;
      sap.next = LIST;
      const r = await act(F8);
      expect(r.error).toBe(false);
      expect(sap.acts).toEqual(["key 8"]);
    });
  });
});

describe("an action after SAP's answer to a step was lost on the connection (DIAG)", () => {
  /** A DIAG session (the real driver, over fake traffic) where SAP's answer to the last request was lost. */
  async function lost() {
    const f = fakeDriver(diagScreen([win({ title: "Display Order", program: "SAPMZA03", dynpro: "0100" })]));
    await f.d.refresh();
    const surface = { name: "sapgui", method: "diag", discover: async () => [{ ...f.d.info }], open: async () => f.d, doctor: async () => [] } as unknown as Surface;
    const { server } = createServer({ recordTools: true, policy: policyFromEnv({ SAP_WRITE: "off" }), surfaces: [surface], record: recorderOptionsFromEnv({ SAP_RECORD_DIR: await tmp("saplost-") }, "test") });
    const client = new Client({ name: "test", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const call = async (args: Record<string, unknown>) => {
      const r = (await client.callTool({ name: "sap_act", arguments: args })) as { isError?: boolean; content: { text?: string }[] };
      return { error: r.isError === true, text: r.content.map((c) => c.text ?? "").join("\n") };
    };
    f.traffic.client(message([windowStart(), idItem(0x04, 0x26, [0, 0, 0, 1])], { info: 0 }));
    f.traffic.trouble(0);
    const sent = () => f.log.filter((x) => x.op === "act").length;
    return { call, sent };
  }

  test("the look before the guard does not take that screen as the state for the action: nothing is sent, the screen is shown", async () => {
    const { call, sent } = await lost();
    const r = await call({ do: "key", key: 0 });
    expect(r.error).toBe(true);
    expect(r.text.split("\n")[0]).toBe(
      "Not run: SAP's answer to a step sent before this action was lost on the connection, so the session's state is not known for sure. Read the screen below (the last one read) and its NOTE, then send it again.",
    );
    expect(lostAnswer(r.text)).toBe(true);
    expect(sent()).toBe(0);
    // Seen once, actions go on from that screen.
    await call({ do: "key", key: 0 });
    expect(sent()).toBe(1);
  });

  test("a batch: nothing runs", async () => {
    const { call, sent } = await lost();
    const r = await call({ actions: [{ do: "key", key: 0 }] });
    expect(r.error).toBe(false);
    expect(r.text.split("\n")[0]).toStartWith("Ran 0 of 1 actions. Stopped: action 1 ({\"do\":\"key\",\"key\":0}) did not run: SAP's answer to a step sent before it was lost on the connection");
    expect(lostAnswer(r.text)).toBe(true);
    expect(sent()).toBe(0);
  });
});
