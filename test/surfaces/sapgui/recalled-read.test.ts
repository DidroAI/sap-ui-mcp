/**
 * SAP GUI scripting: the first action of a call is judged on the screen read before it, with no new read, and runs only
 * when the read right before the act finds that very screen, control for control (Driver.recall). Each read walks every
 * control over COM (0.5 s on average in the 0.9.0 timing slice): a call's first action took three, now two.
 *
 * The guard half: anything that changed since the read before (a tick, a button's text, the control that has the
 * focus, a popup) is found by the read right before the act, and the action is then judged again on the screen as it
 * is. Op logs of a fake host; synthetic screens, no SAP data.
 */
import { describe, expect } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { policyFromEnv } from "../../../src/guard/guard.js";
import { NotAsRecalled, type Recalled, type Surface } from "../../../src/core/types.js";
import type { Control, Screen, Transport } from "../../../src/surfaces/sapgui/facts.js";
import { HostError } from "../../../src/surfaces/sapgui/host.js";
import { sapguiSurface } from "../../../src/surfaces/sapgui/index.js";
import { createServer } from "../../../src/mcp/server.js";
import { concurrentTests } from "../../helpers/concurrent.js";
import { tempDirs } from "../../helpers/tmp.js";

const tmp = tempDirs();
// Each test has a world, a host and a server of its own, and mostly waits a model's turn: they run at once.
const { test } = concurrentTests(
  () => ({}),
  () => {},
);
const ctl = (id: string, type: string, text = "", extra: Partial<Control> = {}): Control => ({ id, type, name: id.slice(id.lastIndexOf("/") + 1), text, tip: "", ...extra });
const SES = "/app/con[0]/ses[0]";
const SID = `sapgui:${SES}`;

/**
 * A report's selection screen (ZRUNPOST 1000) with "Test Run" ticked, a field, and a "Post" button in its body. Enter
 * leads to screen 2000 and back; F8 runs the report. `afterInfo` and `afterRead` run once after the next info or screen
 * read: what a person (or SAP) does at that moment. Info answers as the host's Session-Facts does: no control.
 */
function world(write: "on" | "off" = "off", recall?: boolean) {
  const s = { screen: "1000", test: true, tip: "Execute   (F8)", focus: "wnd[0]/usr/ctxtP_BUKRS", popup: false, busy: false, title: "", ran: false, saved: false, field: "1000", unread: "" };
  const log: string[] = [];
  let onInfo: (() => void) | undefined;
  let onRead: (() => void) | undefined;
  const windows = () => [{ id: "wnd[0]", title: s.title || `Report ${s.screen}` }, ...(s.popup ? [{ id: "wnd[1]", title: "Information" }] : [])];
  const scr = (): Screen => ({
    transaction: "ZRUN",
    program: "ZRUNPOST",
    screen: s.screen,
    system: "ABA",
    client: "800",
    language: "EN",
    activeWindow: s.popup ? "wnd[1]" : "wnd[0]",
    focus: s.popup ? "wnd[1]/tbar[0]/btn[0]" : s.focus,
    windows: [
      {
        ...windows()[0]!,
        controls: [
          ctl("wnd[0]/tbar[0]/okcd", "GuiOkCodeField", "", { changeable: true }),
          ctl("wnd[0]/tbar[0]/btn[11]", "GuiButton", "", { tip: "Save   (Ctrl+S)" }),
          ctl("wnd[0]/tbar[1]/btn[8]", "GuiButton", "", { tip: s.tip }),
          ctl("wnd[0]/usr/ctxtP_BUKRS", "GuiCTextField", s.field, { label: "Company Code", changeable: true }),
          ctl("wnd[0]/usr/chkP_TEST", "GuiCheckBox", "Test Run", { selected: s.test, changeable: true }),
          ctl("wnd[0]/usr/btnPOST", "GuiButton", "Post", { changeable: true }),
          ctl("wnd[0]/sbar", "GuiStatusbar", "", { messageType: "" }),
        ],
      },
      ...(s.popup ? [{ ...windows()[1]!, controls: [ctl("wnd[1]/usr/txtMESSAGE", "GuiTextField", "Nothing was selected"), ctl("wnd[1]/tbar[0]/btn[0]", "GuiButton", "", { tip: "Continue   (Enter)" })] }] : []),
    ],
  });
  const host: Transport = {
    async request<T>(op: string, params: Record<string, unknown> = {}): Promise<T> {
      if (op === "act") {
        const a = params.action as Record<string, unknown>;
        log.push(`act:${String(a.do)}${a.key !== undefined ? `:${String(a.key)}` : ""}`);
        if (a.do === "key" && Number(a.key) === 8) s.ran = true;
        if (a.do === "key" && Number(a.key) === 11) s.saved = true;
        if (a.do === "key" && Number(a.key) === 0) {
          if (s.popup) s.popup = false;
          else s.screen = s.screen === "1000" ? "2000" : "1000";
        }
        if (a.do === "set") s.field = String(a.value);
        return { done: true } as T;
      }
      log.push(op);
      // SAP GUI answers no read (a step still running): the host's own error.
      if (op === "screen" && s.unread) throw new HostError(s.unread);
      if (op === "screen") {
        const r = scr();
        const f = onRead;
        onRead = undefined;
        f?.();
        return r as T;
      }
      if (op === "info") {
        const r = { id: SES, busy: s.busy, system: "ABA", client: "800", transaction: "ZRUN", program: "ZRUNPOST", screen: s.screen, sessionNumber: 1, activeWindow: s.popup ? "wnd[1]" : "wnd[0]", windows: windows() };
        const f = onInfo;
        onInfo = undefined;
        f?.();
        return r as T;
      }
      if (op === "sessions") return { active: SES, connections: [{ id: "/app/con[0]", description: "DEM", disabledByServer: false, sessions: [{ id: SES, busy: false, system: "ABA", client: "800", transaction: "ZRUN", sessionNumber: 1 }] }] } as T;
      if (op === "describe") return { found: false } as T;
      throw new HostError(`UNKNOWN_OP: ${op}`);
    },
    close() {},
  };
  const surface = sapguiSurface({ SAP_WRITE: write }, { platform: "win32", transport: host, watchTransport: host, ...(recall === undefined ? {} : { recall }) });
  return { s, log, surface, write, afterInfo: (f: () => void) => (onInfo = f), afterRead: (f: () => void) => (onRead = f) };
}

async function serverOn(w: { surface: Surface; log: string[]; write: "on" | "off" }, record?: string) {
  // pollMs: the waits between two looks at SAP (a new session after "/o") are short here.
  const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: w.write }), surfaces: [w.surface], pollMs: 5, ...(record ? { record: { dir: record, auto: false, by: "test", pollMs: 5 }, recordTools: true } : {}) });
  const client = new Client({ name: "t", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown>) => {
    w.log.length = 0;
    const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
    return { error: !!r.isError, text: r.content.map((c) => c.text).join("\n"), ops: [...w.log] };
  };
  return { call, close: () => client.close() };
}
const reads = (ops: string[]) => ops.filter((o) => o === "screen").length;
/** The screen reads before the first step sent. */
const readsBefore = (ops: string[]) => reads(ops.slice(0, Math.max(0, ops.findIndex((o) => o.startsWith("act:")))));
/** The model's turn between two calls: longer than any reuse of a read by its age. */
const think = (ms = 350) => new Promise((r) => setTimeout(r, ms));
const ENTER = { do: "key", key: "Enter" };
const F8 = { do: "key", key: "F8" };

describe("a call's first action is judged on the read before it: one whole read right before the act, not two", () => {
  test("key Enter a turn after a look: 2 screen reads (was 3), the read before the key right before it", async () => {
    const w = world();
    const { call, close } = await serverOn(w);
    await call("sap_look", {});
    await think();
    const r = await call("sap_act", ENTER);
    expect(r.error).toBe(false);
    expect(r.text).toContain("SCREEN 2000");
    expect(reads(r.ops)).toBe(2);
    // Nothing is asked of SAP GUI between the read that confirms the screen and the key.
    expect(r.ops[r.ops.indexOf("act:key:0") - 1]).toBe("screen");
    expect(readsBefore(r.ops)).toBe(1);
    await close();
  });

  test("three single keys, a turn apart each: 2 reads per call, each answer the screen after its key", async () => {
    const w = world();
    const { call, close } = await serverOn(w);
    await call("sap_look", {});
    for (const screen of ["2000", "1000", "2000"]) {
      await think();
      const r = await call("sap_act", ENTER);
      expect(r.error).toBe(false);
      expect(r.text).toContain(`SCREEN ${screen}`);
      expect(reads(r.ops)).toBe(2);
    }
    await close();
  });

  test("[key Enter, look id] a turn after a look: 2 reads (was 3)", async () => {
    const w = world();
    const { call, close } = await serverOn(w);
    await call("sap_look", {});
    await think();
    const r = await call("sap_act", { actions: [ENTER, { do: "look", id: "ctxtP_BUKRS" }] });
    expect(r.error).toBe(false);
    expect(r.text).toContain('ctxtP_BUKRS  field  Company Code = "1000"');
    expect(reads(r.ops)).toBe(2);
    await close();
  });

  test("[set, key Enter]: 2 reads (was 3); [key Enter, key Enter]: 4 (was 5), the second key's check a read of its own", async () => {
    const w = world();
    const { call, close } = await serverOn(w);
    await call("sap_look", {});
    await think();
    const typed = await call("sap_act", { actions: [{ do: "set", id: "ctxtP_BUKRS", value: "2000" }, ENTER] });
    expect(typed.error).toBe(false);
    expect(w.s.field).toBe("2000");
    expect(reads(typed.ops)).toBe(2);
    await think();
    const two = await call("sap_act", { actions: [{ ...ENTER, expect: { screen: "*" } }, ENTER] });
    expect(two.text).toContain("Ran 2 actions");
    expect(reads(two.ops)).toBe(4);
    const second = two.ops.lastIndexOf("act:key:0");
    expect(two.ops.slice(two.ops.indexOf("act:key:0") + 1, second).filter((o) => o === "screen").length).toBe(2);
    await close();
  });

  test("a focus, which stays in SAP GUI: 1 read, the check (was 2)", async () => {
    for (const [recall, n] of [[true, 1], [false, 2]] as const) {
      const w = world("off", recall);
      const { call, close } = await serverOn(w);
      await call("sap_look", {});
      await think();
      const r = await call("sap_act", { do: "focus", id: "chkP_TEST" });
      expect(r.error).toBe(false);
      expect(reads(r.ops)).toBe(n);
      await close();
    }
  });

  test("no read before (the first call on a session): the judge reads, then the check (3 reads, as before)", async () => {
    const w = world();
    const { call, close } = await serverOn(w);
    const r = await call("sap_act", ENTER);
    expect(r.error).toBe(false);
    expect(reads(r.ops)).toBe(3);
    await close();
  });

  test("the answer after a failed call is a read too: the next call's action is judged on it (2 reads)", async () => {
    const w = world();
    const { call, close } = await serverOn(w);
    const no = await call("sap_act", { do: "press", id: "btnNOPE" });
    expect(no.error).toBe(true);
    await think();
    const r = await call("sap_act", ENTER);
    expect(r.error).toBe(false);
    expect(reads(r.ops)).toBe(2);
    await close();
  });

  test("a surface opened with recall off judges on a read of its own, as before (3 reads)", async () => {
    const w = world("off", false);
    const { call, close } = await serverOn(w);
    await call("sap_look", {});
    await think();
    const r = await call("sap_act", ENTER);
    expect(r.error).toBe(false);
    expect(reads(r.ops)).toBe(3);
    await close();
  });
});

describe("GUARD, SAP_WRITE=off: what changed since the read before is found by the read right before the act, and judged", () => {
  test("control: F8 with Test Run ticked runs, on one read before it", async () => {
    const w = world();
    const { call, close } = await serverOn(w);
    await call("sap_look", {});
    await think();
    const r = await call("sap_act", F8);
    expect(r.error).toBe(false);
    expect(w.s.ran).toBe(true);
    expect(readsBefore(r.ops)).toBe(1);
    await close();
  });

  test("Test Run unticked in the model's turn (by a person): F8 refused, not sent", async () => {
    const w = world();
    const { call, close } = await serverOn(w);
    await call("sap_look", {});
    w.s.test = false;
    await think();
    const r = await call("sap_act", F8);
    expect(r.error).toBe(true);
    expect(r.text).toContain('"Test Run" is not chosen');
    expect(r.ops.some((o) => o.startsWith("act:"))).toBe(false);
    expect(w.s.ran).toBe(false);
    await close();
  });

  test("Test Run unticked right after the facts the judge took (info cannot see a tick): F8 refused, not sent", async () => {
    const w = world();
    const { call, close } = await serverOn(w);
    await call("sap_look", {});
    await think();
    w.afterInfo(() => (w.s.test = false));
    const r = await call("sap_act", F8);
    expect(r.error).toBe(true);
    expect(r.text).toContain('"Test Run" is not chosen');
    expect(r.ops.some((o) => o.startsWith("act:"))).toBe(false);
    expect(w.s.ran).toBe(false);
    await close();
  });

  test("Execute (F8) turned Post (F8) since the read before, same dynpro and title: F8 refused, not sent", async () => {
    const w = world();
    const { call, close } = await serverOn(w);
    await call("sap_look", {});
    await think();
    w.afterInfo(() => (w.s.tip = "Post   (F8)"));
    const r = await call("sap_act", F8);
    expect(r.error).toBe(true);
    expect(r.text).toMatch(/Refused: this action may write/);
    expect(w.s.ran).toBe(false);
    await close();
  });

  test("the focus moved onto the Post button since the read before (the view does not say the focus): Enter refused, not sent", async () => {
    const w = world();
    const { call, close } = await serverOn(w);
    const before = await call("sap_look", {});
    await think();
    w.s.focus = "wnd[0]/usr/btnPOST";
    // The view is the same, line for line: only the whole read tells the two screens apart.
    const d = await w.surface.open({ id: SID, surface: "sapgui", where: "test" });
    expect(await d.look({ compact: true })).toBe(before.text.slice(before.text.indexOf("TRANSACTION")));
    w.s.focus = "wnd[0]/usr/ctxtP_BUKRS";
    await call("sap_look", {});
    await think();
    w.afterInfo(() => (w.s.focus = "wnd[0]/usr/btnPOST"));
    const r = await call("sap_act", ENTER);
    expect(r.error).toBe(true);
    expect(r.text).toMatch(/Refused: this action may write.*focus on the button/s);
    expect(r.ops.some((o) => o.startsWith("act:"))).toBe(false);
    expect(w.s.screen).toBe("1000");
    await close();
  });

  test("control for the focus: with the focus where it was, Enter runs", async () => {
    const w = world();
    const { call, close } = await serverOn(w);
    await call("sap_look", {});
    await think();
    const r = await call("sap_act", ENTER);
    expect(r.error).toBe(false);
    expect(w.s.screen).toBe("2000");
    await close();
  });

  test("a popup came up since the read before: Enter is judged on the popup's screen, read again right before it goes", async () => {
    const w = world();
    const { call, close } = await serverOn(w);
    await call("sap_look", {});
    await think();
    w.afterInfo(() => (w.s.popup = true));
    const r = await call("sap_act", ENTER);
    // The read before no longer is the screen: nothing is sent on its verdict. Judged again, Enter answers the popup.
    expect(r.error).toBe(false);
    expect(readsBefore(r.ops)).toBe(2);
    expect(w.s.popup).toBe(false);
    expect(w.s.screen).toBe("1000");
    await close();
  });

  test("judged again on the screen read, and that screen changes before the next read: Not run, nothing sent (as before)", async () => {
    const w = world();
    const { call, close } = await serverOn(w);
    await call("sap_look", {});
    await think();
    // After the judge's facts a popup comes up; right after the read that finds it (and judges Enter on it), a field changes.
    w.afterInfo(() => {
      w.s.popup = true;
      w.afterRead(() => (w.s.field = "9999"));
    });
    const r = await call("sap_act", ENTER);
    expect(r.error).toBe(true);
    expect(r.text).toContain("Not run: the screen changed after it was judged");
    expect(r.ops.some((o) => o.startsWith("act:"))).toBe(false);
    expect(w.s.popup).toBe(true);
    await close();
  });

  test("a batch whose first action no longer finds the screen read before: judged again, F8 refused, not sent", async () => {
    const w = world();
    const { call, close } = await serverOn(w);
    await call("sap_look", {});
    await think();
    w.afterInfo(() => (w.s.test = false));
    const r = await call("sap_act", { actions: [F8, { do: "look" }] });
    expect(r.error).toBe(true);
    expect(r.text).toContain('"Test Run" is not chosen');
    expect(r.ops.some((o) => o.startsWith("act:"))).toBe(false);
    expect(w.s.ran).toBe(false);
    await close();
  });

  test("[set, F8] with Test Run unticked since the read before: the set is judged again and typed, F8 refused", async () => {
    const w = world();
    const { call, close } = await serverOn(w);
    await call("sap_look", {});
    await think();
    w.afterInfo(() => (w.s.test = false));
    const r = await call("sap_act", { actions: [{ do: "set", id: "ctxtP_BUKRS", value: "3000" }, F8] });
    expect(r.text).toContain("Ran 1 of 2 actions");
    expect(r.text).toContain('"Test Run" is not chosen');
    expect(r.ops.filter((o) => o.startsWith("act:"))).toEqual(["act:set"]);
    expect(w.s.ran).toBe(false);
    await close();
  });

  test("with an agent's recording on, a screen that moved since the read before is judged again: no key on the old verdict", async () => {
    const w = world();
    const dir = await tmp("sapgui-recall-rec-");
    const { call, close } = await serverOn(w, dir);
    const started = await call("sap_record", { op: "start", name: "moving" });
    expect(started.error).toBe(false);
    await think();
    w.afterInfo(() => (w.s.test = false));
    const r = await call("sap_act", F8);
    expect(r.error).toBe(true);
    expect(r.text).toContain('"Test Run" is not chosen');
    expect(r.ops.some((o) => o.startsWith("act:"))).toBe(false);
    expect(w.s.ran).toBe(false);
    await close();
  });

  test("the read right before the act fails (SAP GUI busy): said as when the judge's read fails, with no read more and nothing sent", async () => {
    for (const args of [ENTER, { actions: [ENTER, { do: "look" }] }]) {
      const before = world("off", false);
      const now = world();
      const answers: { text: string; reads: number }[] = [];
      for (const w of [before, now]) {
        const { call, close } = await serverOn(w);
        await call("sap_look", {});
        await think();
        w.afterInfo(() => (w.s.unread = "BUSY: the session is busy"));
        const r = await call("sap_act", args);
        expect(r.error).toBe(true);
        expect(r.text).toContain("SAP GUI is still busy with the last step");
        expect(r.ops.some((o) => o.startsWith("act:"))).toBe(false);
        answers.push({ text: r.text, reads: reads(r.ops) });
        // No step of the history: the next call's answer is not said against a failed step.
        w.s.unread = "";
        const next = await call("sap_act", ENTER);
        expect(next.error).toBe(false);
        expect(w.s.screen).toBe("2000");
        await close();
      }
      // The same answer, and as many reads asked of SAP GUI, as with the judge reading the screen itself.
      expect(answers[1]).toEqual(answers[0] as { text: string; reads: number });
    }
  });

  test("a busy session, or another title, in the facts the judge took: the judge reads the screen itself (as before)", async () => {
    for (const change of [(w: ReturnType<typeof world>) => (w.s.title = "Report 1000 (changed)"), (w: ReturnType<typeof world>) => (w.s.popup = true)]) {
      const w = world();
      const { call, close } = await serverOn(w);
      await call("sap_look", {});
      change(w);
      await think();
      const r = await call("sap_act", ENTER);
      expect(r.error).toBe(false);
      expect(readsBefore(r.ops)).toBe(2);
      await close();
    }
  });
});

describe("the answer is the one a judgement on a read of its own gives, with as many reads or fewer", () => {
  type W = ReturnType<typeof world>;
  const cases: [name: string, args: Record<string, unknown>, change?: ((w: W) => void) | undefined, write?: "on" | "off"][] = [
    ["Enter", ENTER],
    ["F8 with Test Run ticked", F8],
    ["F8 with Test Run unticked in the model's turn", F8, (w) => (w.s.test = false)],
    ["F8 that turned Post in the model's turn", F8, (w) => (w.s.tip = "Post   (F8)")],
    ["Enter with the focus moved onto Post", ENTER, (w) => (w.s.focus = "wnd[0]/usr/btnPOST")],
    ["Enter on a popup that came up", ENTER, (w) => (w.s.popup = true)],
    ["a set", { do: "set", id: "ctxtP_BUKRS", value: "3000" }],
    ["a set into a field whose text changed", { do: "set", id: "ctxtP_BUKRS", value: "3000" }, (w) => (w.s.field = "1234")],
    ["[set, Enter]", { actions: [{ do: "set", id: "ctxtP_BUKRS", value: "3000" }, ENTER] }],
    ["[Enter, look]", { actions: [ENTER, { do: "look", id: "chkP_TEST" }] }],
    ["an id the screen does not have", { do: "press", id: "btnNOPE" }],
    ["a write refused: the Post button", { do: "press", id: "btnPOST" }],
    ["Save with writes off", { do: "key", key: "Ctrl+S" }],
    ["Save with writes on", { do: "key", key: "Ctrl+S" }, undefined, "on"],
    ["Save with writes on, another screen since", { do: "key", key: "Ctrl+S" }, (w) => (w.s.screen = "2000"), "on"],
    ["[F8, look] with Test Run unticked", { actions: [F8, { do: "look" }] }, (w) => (w.s.test = false)],
    ["/o: a new session", { do: "okcode", value: "/oZRUN" }],
  ];
  for (const [name, args, change, write] of cases) {
    test(name, async () => {
      const out: { error: boolean; text: string; sent: string[]; reads: number; state: string }[] = [];
      for (const recall of [false, true]) {
        const w = world(write ?? "off", recall);
        const { call, close } = await serverOn(w);
        await call("sap_look", {});
        change?.(w);
        await think();
        const r = await call("sap_act", args);
        out.push({ error: r.error, text: r.text, sent: r.ops.filter((o) => o.startsWith("act:")), reads: reads(r.ops), state: JSON.stringify(w.s) });
        await close();
      }
      const [own, recalled] = out as [(typeof out)[number], (typeof out)[number]];
      expect({ ...recalled, reads: 0 }).toEqual({ ...own, reads: 0 });
      expect(recalled.reads).toBeLessThanOrEqual(own.reads);
    });
  }
});

describe("GUARD, SAP_WRITE=on: a write goes only to the screen the agent was last shown, recalled or not", () => {
  const SAVE = { do: "key", key: "Ctrl+S" };
  test("control: Save on the screen last shown runs, on one read before it", async () => {
    const w = world("on");
    const { call, close } = await serverOn(w);
    await call("sap_look", {});
    await think();
    const r = await call("sap_act", SAVE);
    expect(r.error).toBe(false);
    expect(w.s.saved).toBe(true);
    expect(readsBefore(r.ops)).toBe(1);
    await close();
  });

  test("another screen since the read before: Save is not run, and the answer shows the screen", async () => {
    const w = world("on");
    const { call, close } = await serverOn(w);
    await call("sap_look", {});
    await think();
    w.afterInfo(() => (w.s.screen = "2000"));
    const r = await call("sap_act", SAVE);
    expect(r.error).toBe(true);
    expect(r.text).toContain("Not run: it may write, and SAP is not on the screen you last saw");
    expect(r.text).toContain("SCREEN 2000");
    expect(w.s.saved).toBe(false);
    await close();
  });
});

describe("SapguiDriver.recall: when the read before serves a judgement", () => {
  const open = (w: ReturnType<typeof world>) => w.surface.open({ id: SID, surface: "sapgui", where: "test" });
  test("after a whole read and facts that say the same screen: its view, with no request to SAP GUI", async () => {
    const w = world();
    const d = await open(w);
    expect(d.recall?.()).toBeUndefined();
    const view = await d.look({ compact: true });
    // Not without the session's facts taken just now.
    expect(d.recall?.()).toBeUndefined();
    await d.refresh();
    w.log.length = 0;
    const r = d.recall?.() as Recalled;
    expect(r?.view).toBe(view);
    expect(w.log).toEqual([]);
    // The judgement on it reads nothing either.
    await d.assess({ do: "key", key: 0 }, { writes: "off", recalled: r });
    expect(w.log).toEqual([]);
  });

  test("not with facts older than a moment, a busy session, another title or a popup in front", async () => {
    const w = world();
    const d = await open(w);
    await d.look({ compact: true });
    await d.refresh();
    await think();
    expect(d.recall?.()).toBeUndefined();
    for (const change of [(x: ReturnType<typeof world>) => (x.s.busy = true), (x: ReturnType<typeof world>) => (x.s.title = "Other"), (x: ReturnType<typeof world>) => (x.s.popup = true)]) {
      const x = world();
      const dx = await open(x);
      await dx.look({ compact: true });
      change(x);
      await dx.refresh();
      expect(dx.recall?.()).toBeUndefined();
    }
  });

  test("not once a step was sent (it may have changed the screen), and not a read with what a set changed", async () => {
    const w = world();
    const d = await open(w);
    await d.look({ compact: true });
    await d.act({ do: "key", key: 0 });
    await d.refresh();
    expect(d.recall?.()).toBeUndefined();
    await d.look({ compact: true });
    await d.act({ do: "set", id: "ctxtP_BUKRS", value: "9" });
    await d.refresh();
    expect(d.recall?.()).toBeUndefined();
  });

  test("the check with a recalled read: the same screen passes on one read; any difference throws NotAsRecalled", async () => {
    const w = world();
    const d = await open(w);
    const view = await d.look({ compact: true });
    await d.refresh();
    const r = d.recall?.() as Recalled;
    w.log.length = 0;
    expect(await d.look({ compact: true, fresh: true, recalled: r })).toBe(view);
    expect(w.log).toEqual(["screen"]);
    for (const change of [
      (x: ReturnType<typeof world>) => (x.s.focus = "wnd[0]/usr/btnPOST"),
      (x: ReturnType<typeof world>) => (x.s.test = false),
      (x: ReturnType<typeof world>) => (x.s.tip = "Post   (F8)"),
      (x: ReturnType<typeof world>) => (x.s.field = "1001"),
      (x: ReturnType<typeof world>) => (x.s.popup = true),
    ]) {
      const x = world();
      const dx = await open(x);
      await dx.look({ compact: true });
      await dx.refresh();
      const rx = dx.recall?.() as Recalled;
      expect(rx).toBeDefined();
      change(x);
      await expect(dx.look({ compact: true, fresh: true, recalled: rx })).rejects.toBeInstanceOf(NotAsRecalled);
    }
  });

  test("a recalled read that is no longer the last read judges nothing: NotAsRecalled", async () => {
    const w = world();
    const d = await open(w);
    await d.look({ compact: true });
    await d.refresh();
    const r = d.recall?.() as Recalled;
    expect(r).toBeDefined();
    await think();
    await d.look({ compact: true });
    await expect(d.assess({ do: "key", key: 0 }, { writes: "off", recalled: r })).rejects.toBeInstanceOf(NotAsRecalled);
  });
});
