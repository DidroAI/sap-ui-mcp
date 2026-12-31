/**
 * How often SAP GUI scripting reads the whole screen: every read walks every control over COM, 0.3 to 0.9 s on a
 * plain screen and seconds on VA01 or FB50 (bench 0.8.4). Op logs of a fake host: what is sent and what is read.
 * Synthetic screens: no SAP data.
 */
import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { policyFromEnv } from "../../../src/guard/guard.js";
import type { Control, Screen, Transport } from "../../../src/surfaces/sapgui/facts.js";
import { HostError, HostTimeout } from "../../../src/surfaces/sapgui/host.js";
import { sapguiSurface } from "../../../src/surfaces/sapgui/index.js";
import { createServer } from "../../../src/mcp/server.js";
import { connect } from "../../../src/sdk/index.js";
import type { Surface } from "../../../src/core/types.js";
import { tempDirs } from "../../helpers/tmp.js";

const tmp = tempDirs();

const ctl = (id: string, type: string, text = "", extra: Partial<Control> = {}): Control => ({ id, type, name: id.slice(id.lastIndexOf("/") + 1), text, tip: "", ...extra });
const SID = "sapgui:/app/con[0]/ses[0]";

/** A host that answers from `scr`, logs "screen", "info" and "act:<do>(<to>)", and lets `act` change the world. */
function hostOf(scr: () => Screen, act: (a: Record<string, unknown>) => Record<string, unknown> | void = () => {}) {
  const log: string[] = [];
  const host: Transport = {
    async request<T>(op: string, params: Record<string, unknown> = {}): Promise<T> {
      if (op === "screen") {
        log.push("screen");
        return scr() as T;
      }
      if (op === "describe") return { found: false } as T;
      if (op === "act") {
        const a = params.action as Record<string, unknown>;
        log.push(`act:${String(a.do)}${a.to !== undefined ? `(${String(a.to)})` : ""}`);
        return { done: true, ...(act(a) ?? {}) } as T;
      }
      throw new HostError(`UNKNOWN_OP: ${op}`);
    },
    close() {},
  };
  return { host, log };
}

describe("a read of rows sends and reads only what it needs (F3)", () => {
  /** A classic list of 10 lines with no title rows, 2 on the screen, at its top. */
  function list() {
    let pos = 0;
    const area = "wnd[0]/usr";
    const scr = (): Screen => {
      const cs: Control[] = [ctl("wnd[0]", "GuiMainWindow", "Docs"), ctl(area, "GuiUserArea", "", { scroll: { position: pos, maximum: 8, pageSize: 2 } })];
      for (let r = 0; r < 2; r++) cs.push(ctl(`${area}/lbl[1,${r}]`, "GuiLabel", `DOC${pos + r}`));
      return { transaction: "ZDOC", program: "ZDOC", screen: "0100", language: "EN", activeWindow: "wnd[0]", windows: [{ id: "wnd[0]", title: "Docs", controls: cs }] };
    };
    return hostOf(scr, (a) => {
      const from = pos;
      if (a.do === "scroll" && typeof a.to === "number") pos = Math.max(0, Math.min(8, a.to));
      return { from, first: pos, visible: 2, total: 10 };
    });
  }

  test("a list at its top, rows 0-9: no scroll to where it is, and the page it was read at again serves after the scroll back", async () => {
    const { host, log } = list();
    const d = await sapguiSurface({}, { platform: "win32", transport: host }).open({ id: SID, surface: "sapgui", where: "test" });
    const out = await d.look({ id: "usr", rows: { from: 0, to: 9 }, compact: true });
    // Was: screen act:scroll(0) screen act:scroll(1) screen ... act:scroll(9) screen act:scroll(0) screen (8 reads, 7 scrolls).
    expect(log.join(" ")).toBe("screen act:scroll(1) screen act:scroll(3) screen act:scroll(5) screen act:scroll(7) screen act:scroll(9) screen act:scroll(0)");
    expect(out.split("\n").filter((l) => l.startsWith("  row "))).toEqual(Array.from({ length: 10 }, (_, i) => `  row ${i}: DOC${i} {1}`));
    expect(out.split("\n").at(-1)).toStartWith("  (rows 0 to 9 of 10; the list is scrolled back to its top, as it was.");
  });

  test("a list SAP does not bring back: read again, and not said to be back", async () => {
    let pos = 0;
    let stuck = false;
    const area = "wnd[0]/usr";
    const scr = (): Screen => {
      const cs: Control[] = [ctl("wnd[0]", "GuiMainWindow", "Docs"), ctl(area, "GuiUserArea", "", { scroll: { position: pos, maximum: 8, pageSize: 2 } })];
      for (let r = 0; r < 2; r++) cs.push(ctl(`${area}/lbl[1,${r}]`, "GuiLabel", `DOC${pos + r}`));
      return { transaction: "ZDOC", program: "ZDOC", screen: "0100", language: "EN", activeWindow: "wnd[0]", windows: [{ id: "wnd[0]", title: "Docs", controls: cs }] };
    };
    const { host, log } = hostOf(scr, (a) => {
      const from = pos;
      // The scroll back to the top is held where it is (a message in the status bar).
      if (a.do === "scroll" && typeof a.to === "number" && !(stuck && a.to === 0)) pos = Math.max(0, Math.min(8, a.to));
      if (pos === 8) stuck = true;
      return { from, first: pos, visible: 2, total: 10 };
    });
    const d = await sapguiSurface({}, { platform: "win32", transport: host }).open({ id: SID, surface: "sapgui", where: "test" });
    const out = await d.look({ id: "usr", rows: { from: 0, to: 9 }, compact: true });
    // The page read at the top does not serve: the list stands elsewhere, and is read there.
    expect(log.slice(log.lastIndexOf("act:scroll(0)") + 1)).toContain("screen");
    expect(out).not.toContain("scrolled back");
  });

  test("a table control at the row asked for: no scroll and no read more", async () => {
    let first = 0;
    const table = "wnd[0]/usr/tblZT";
    const scr = (): Screen => ({
      transaction: "ZT",
      program: "ZT",
      screen: "0100",
      language: "EN",
      activeWindow: "wnd[0]",
      windows: [
        {
          id: "wnd[0]",
          title: "Items",
          controls: [
            ctl("wnd[0]", "GuiMainWindow", "Items"),
            ctl(table, "GuiTableControl", "", { rowCount: 6, visibleRowCount: 2, firstRow: first, columns: ["Item"] }),
            ctl(`${table}/txtZI-POSNR[0,0]`, "GuiTextField", String((first + 1) * 10), { name: "ZI-POSNR", changeable: false }),
            ctl(`${table}/txtZI-POSNR[0,1]`, "GuiTextField", String((first + 2) * 10), { name: "ZI-POSNR", changeable: false }),
          ],
        },
      ],
    });
    const { host, log } = hostOf(scr, (a) => {
      const from = first;
      if (a.do === "scroll") first = Math.max(0, Math.min(4, Number(a.to)));
      return { from, first, visible: 2, total: 6 };
    });
    const d = await sapguiSurface({}, { platform: "win32", transport: host }).open({ id: SID, surface: "sapgui", where: "test" });
    const out = await d.look({ id: "tblZT", rows: { from: 0, to: 1 }, compact: true });
    // Was: screen act:scroll(0) screen.
    expect(log.join(" ")).toBe("screen");
    expect(out.split("\n").filter((l) => l.startsWith("  row "))).toEqual(["  row 0: Item=10", "  row 1: Item=20"]);
    // Further down: scrolled there and read, then back with nothing read.
    log.length = 0;
    const more = await d.look({ id: "tblZT", rows: { from: 2, to: 3 }, compact: true });
    expect(log.join(" ")).toBe("screen act:scroll(2) screen act:scroll(0)");
    expect(more.split("\n").filter((l) => l.startsWith("  row "))).toEqual(["  row 2: Item=30", "  row 3: Item=40"]);
  });

  test("a read that stops once its rows hold what it is for (readTable's field list, SAP-243): no page scrolled past it", async () => {
    // ECC's SE16N shows 2 rows of its field list: a read of rows 0-80 scrolled 40 times for a field on row 4 (M5 checks).
    let first = 0;
    const table = "wnd[0]/usr/tblZT";
    const scr = (): Screen => ({
      transaction: "ZT",
      program: "ZT",
      screen: "0100",
      language: "EN",
      activeWindow: "wnd[0]",
      windows: [
        {
          id: "wnd[0]",
          title: "Items",
          controls: [
            ctl("wnd[0]", "GuiMainWindow", "Items"),
            ctl(table, "GuiTableControl", "", { rowCount: 40, visibleRowCount: 2, firstRow: first, columns: ["Item"] }),
            ctl(`${table}/txtZI-POSNR[0,0]`, "GuiTextField", String((first + 1) * 10), { name: "ZI-POSNR", changeable: false }),
            ctl(`${table}/txtZI-POSNR[0,1]`, "GuiTextField", String((first + 2) * 10), { name: "ZI-POSNR", changeable: false }),
          ],
        },
      ],
    });
    const { host, log } = hostOf(scr, (a) => {
      const from = first;
      if (a.do === "scroll") first = Math.max(0, Math.min(38, Number(a.to)));
      return { from, first, visible: 2, total: 40 };
    });
    const d = await sapguiSurface({}, { platform: "win32", transport: host }).open({ id: SID, surface: "sapgui", where: "test" });
    const seen: number[] = [];
    const out = await d.look({ id: "tblZT", rows: { from: 0, to: 39 }, compact: true, until: (rows) => (seen.push(rows.length), rows.some((r) => r.endsWith(": Item=50"))) });
    expect(log.join(" ")).toBe("screen act:scroll(2) screen act:scroll(4) screen act:scroll(0)");
    expect(seen).toEqual([2, 4, 6]);
    expect(out.split("\n").filter((l) => l.startsWith("  row ")).at(-1)).toBe("  row 5: Item=60");
    // Without it, the whole range, as before.
    log.length = 0;
    await d.look({ id: "tblZT", rows: { from: 0, to: 39 }, compact: true });
    expect(log.filter((x) => x.startsWith("act:scroll")).length).toBe(20);
  });
});

/**
 * A session's screen 100 <-> 200 on Enter. `then` runs once after the next screen read: what SAP (or a person) does
 * between the judge's read and the act. Info answers as the host's Session-Facts does, from the same state.
 * `recall` false: every judgement reads the screen itself, as it does when there is no read from before to judge on (the
 * first call on a session, a step sent since, a set typed since, facts that say another screen); recalled-read.test.ts
 * has the judgements on the read before.
 */
function world(recall = true) {
  const s = { screen: "100", popup: false, busy: false, fail: false, title: "" };
  const log: string[] = [];
  let then: (() => void) | undefined;
  const windows = () => [{ id: "wnd[0]", title: s.title || `Screen ${s.screen}` }, ...(s.popup ? [{ id: "wnd[1]", title: "Information" }] : [])];
  const scr = (): Screen => ({
    transaction: "ZT",
    program: "ZPROG",
    screen: s.screen,
    system: "ABA",
    client: "800",
    language: "EN",
    activeWindow: s.popup ? "wnd[1]" : "wnd[0]",
    windows: [
      {
        ...windows()[0]!,
        controls: [
          ctl("wnd[0]/tbar[0]/okcd", "GuiOkCodeField", "", { changeable: true }),
          ctl("wnd[0]/usr/ctxtZF-A", "GuiCTextField", "1", { label: "Field A", changeable: true }),
          ctl("wnd[0]/sbar", "GuiStatusbar", "", { messageType: "" }),
        ],
      },
      ...(s.popup ? [{ ...windows()[1]!, controls: [ctl("wnd[1]/usr/txtMESSAGE", "GuiTextField", "Credit limit exceeded"), ctl("wnd[1]/tbar[0]/btn[0]", "GuiButton", "", { tip: "Continue   (Enter)" })] }] : []),
    ],
  });
  const host: Transport = {
    async request<T>(op: string, params: Record<string, unknown> = {}): Promise<T> {
      if (op === "act") {
        const a = params.action as Record<string, unknown>;
        log.push(`act:${String(a.do)}`);
        if (s.fail) throw new HostError("NOT_FOUND: the control could not be found by id");
        if (a.do === "key") s.screen = s.screen === "100" ? "200" : "100";
        return { done: true } as T;
      }
      log.push(op);
      if (op === "screen") {
        const r = scr();
        const t = then;
        then = undefined;
        t?.();
        return r as T;
      }
      if (op === "info") return { id: "/app/con[0]/ses[0]", busy: s.busy, system: "ABA", client: "800", transaction: "ZT", program: "ZPROG", screen: s.screen, sessionNumber: 1, activeWindow: s.popup ? "wnd[1]" : "wnd[0]", windows: windows() } as T;
      if (op === "sessions") return { active: "/app/con[0]/ses[0]", connections: [{ id: "/app/con[0]", description: "DEM", disabledByServer: false, sessions: [{ id: "/app/con[0]/ses[0]", busy: false, system: "ABA", client: "800", transaction: "ZT", sessionNumber: 1 }] }] } as T;
      if (op === "describe") return { found: false } as T;
      throw new HostError(`UNKNOWN_OP: ${op}`);
    },
    close() {},
  };
  const surface = sapguiSurface({ SAP_WRITE: "off" }, { platform: "win32", transport: host, watchTransport: host, recall });
  return { s, log, surface, after: (f: () => void) => (then = f) };
}

async function serverOn(w: { surface: Surface; log: string[] }) {
  const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off" }), surfaces: [w.surface] });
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
/** The model's turn between two calls: longer than any reuse of a read. */
const think = () => new Promise((r) => setTimeout(r, 350));

describe("a read the server just took serves the next look, when nothing was sent since and SAP GUI says the same screen (F1)", () => {
  test("key Enter after a look, the judge reading the screen: the check right before the act is a read of its own, not the judge's (3 reads)", async () => {
    const w = world(false);
    const { call, close } = await serverOn(w);
    await call("sap_look", {});
    await think();
    const r = await call("sap_act", { do: "key", key: "Enter" });
    expect(r.error).toBe(false);
    expect(r.text).toContain("SCREEN 200");
    expect(reads(r.ops)).toBe(3);
    const judged = r.ops.indexOf("screen");
    expect(r.ops.slice(judged + 1, r.ops.indexOf("act:key"))).toContain("screen");
    await close();
  });

  test("key Enter after a look, judged on that look's read: the check right before the act is still a read of its own (2 reads)", async () => {
    const w = world();
    const { call, close } = await serverOn(w);
    await call("sap_look", {});
    await think();
    const r = await call("sap_act", { do: "key", key: "Enter" });
    expect(r.error).toBe(false);
    expect(r.text).toContain("SCREEN 200");
    expect(reads(r.ops)).toBe(2);
    expect(r.ops[r.ops.indexOf("act:key") - 1]).toBe("screen");
    await close();
  });

  test("[key, look id]: the read step reuses the read after the key (3 screen reads with the judge's, not 5; 2 judged on the read before)", async () => {
    for (const [recall, n] of [[false, 3], [true, 2]] as const) {
      const w = world(recall);
      const { call, close } = await serverOn(w);
      await call("sap_look", {});
      await think();
      const r = await call("sap_act", { actions: [{ do: "key", key: "Enter" }, { do: "look", id: "ctxtZF-A" }] });
      expect(r.error).toBe(false);
      expect(r.text).toContain('ctxtZF-A  field  Field A = "1"');
      expect(reads(r.ops)).toBe(n);
      await close();
    }
  });

  test("GUARD: a popup in front between the judge's read and the act: Not run, nothing sent", async () => {
    const w = world(false);
    const { call, close } = await serverOn(w);
    await call("sap_look", {});
    await think();
    // Right after the judge's read: SAP (or a person) opens a popup.
    w.after(() => (w.s.popup = true));
    const r = await call("sap_act", { do: "key", key: "Enter" });
    expect(r.error).toBe(true);
    expect(r.text).toContain("Not run: the screen changed after it was judged");
    expect(r.text).toContain("Credit limit exceeded");
    expect(r.ops).not.toContain("act:key");
    expect(w.s.screen).toBe("100");
    await close();
  });

  test("GUARD: another screen number between the judge's read and the act: Not run, nothing sent", async () => {
    const w = world(false);
    const { call, close } = await serverOn(w);
    await call("sap_look", {});
    await think();
    w.after(() => (w.s.screen = "300"));
    const r = await call("sap_act", { do: "key", key: "Enter" });
    expect(r.error).toBe(true);
    expect(r.text).toContain("Not run: the screen changed after it was judged");
    expect(r.ops).not.toContain("act:key");
    expect(w.s.screen).toBe("300");
    await close();
  });

  test("GUARD: with an agent's recording on, the screen moving after the judge's read still ends in Not run", async () => {
    const w = world(false);
    const dir = await tmp("sapgui-reads-rec-");
    const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off" }), surfaces: [w.surface], record: { dir, auto: false, by: "test", pollMs: 5 }, recordTools: true });
    const client = new Client({ name: "t", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const started = (await client.callTool({ name: "sap_record", arguments: { op: "start", name: "moving" } })) as { isError?: boolean };
    expect(started.isError).toBeFalsy();
    await think();
    w.after(() => (w.s.screen = "300"));
    w.log.length = 0;
    const r = (await client.callTool({ name: "sap_act", arguments: { do: "key", key: "Enter" } })) as { isError?: boolean; content: { text: string }[] };
    expect(r.isError).toBe(true);
    expect(r.content[0]?.text).toContain("Not run: the screen changed after it was judged");
    expect(w.log).not.toContain("act:key");
    await client.close();
  });

  test("a busy session: nothing is reused, the screen is read again", async () => {
    const w = world(false);
    const { call, close } = await serverOn(w);
    await call("sap_look", {});
    await think();
    // Busy from right after the judge's read (the act still runs: this fake answers a busy session's act).
    w.after(() => (w.s.busy = true));
    const r = await call("sap_act", { do: "key", key: "Enter" });
    const judged = r.ops.indexOf("screen");
    expect(r.ops.slice(judged + 1, r.ops.indexOf("act:key"))).toContain("screen");
    await close();
  });
});

/**
 * A report's selection screen (ZRUNPOST 1000): F8 with "Test Run" ticked writes nothing (guard/words.ts
 * updateRunReason). `w.after` runs once after the next screen read; `w.onEnter` after the next read once Enter was
 * sent. Info answers as the host's Session-Facts does: it reads no control, so it cannot say a tick or a button.
 */
function report(recall = true) {
  const s = { test: true, tip: "Execute   (F8)", ran: false };
  const log: string[] = [];
  let then: (() => void) | undefined;
  let entered: (() => void) | undefined;
  const scr = (): Screen => ({
    transaction: "ZRUN",
    program: "ZRUNPOST",
    screen: "1000",
    system: "ABA",
    client: "800",
    language: "EN",
    activeWindow: "wnd[0]",
    windows: [
      {
        id: "wnd[0]",
        title: "Report",
        controls: [
          ctl("wnd[0]/tbar[0]/okcd", "GuiOkCodeField", "", { changeable: true }),
          ctl("wnd[0]/tbar[1]/btn[8]", "GuiButton", "", { tip: s.tip }),
          ctl("wnd[0]/usr/chkP_TEST", "GuiCheckBox", "Test Run", { selected: s.test, changeable: true }),
          ctl("wnd[0]/sbar", "GuiStatusbar", "", { messageType: "" }),
        ],
      },
    ],
  });
  const host: Transport = {
    async request<T>(op: string, params: Record<string, unknown> = {}): Promise<T> {
      if (op === "act") {
        const a = params.action as Record<string, unknown>;
        log.push(`act:${String(a.do)}:${String(a.key)}`);
        if (a.do === "key" && Number(a.key) === 8) s.ran = true;
        if (a.do === "key" && Number(a.key) === 0 && entered) {
          then = entered;
          entered = undefined;
        }
        return { done: true } as T;
      }
      log.push(op);
      if (op === "screen") {
        const r = scr();
        const t = then;
        then = undefined;
        t?.();
        return r as T;
      }
      if (op === "info") return { id: "/app/con[0]/ses[0]", busy: false, system: "ABA", client: "800", transaction: "ZRUN", program: "ZRUNPOST", screen: "1000", sessionNumber: 1, activeWindow: "wnd[0]", windows: [{ id: "wnd[0]", title: "Report" }] } as T;
      if (op === "sessions") return { active: "/app/con[0]/ses[0]", connections: [{ id: "/app/con[0]", description: "DEM", disabledByServer: false, sessions: [{ id: "/app/con[0]/ses[0]", busy: false, system: "ABA", client: "800", transaction: "ZRUN", sessionNumber: 1 }] }] } as T;
      if (op === "describe") return { found: false } as T;
      throw new HostError(`UNKNOWN_OP: ${op}`);
    },
    close() {},
  };
  const surface = sapguiSurface({ SAP_WRITE: "off" }, { platform: "win32", transport: host, watchTransport: host, recall });
  return { s, log, surface, after: (f: () => void) => (then = f), onEnter: (f: () => void) => (entered = f) };
}

describe("GUARD: the check right before an action reads the screen whole: a change info cannot see still refuses, SAP_WRITE=off (F1)", () => {
  const F8 = { do: "key", key: "F8" };
  test("control: F8 with Test Run ticked runs; with it off from the start it is refused", async () => {
    const w = report();
    const { call, close } = await serverOn(w);
    await call("sap_look", {});
    await think();
    const ran = await call("sap_act", F8);
    expect(ran.error).toBe(false);
    expect(w.s.ran).toBe(true);
    const v = report();
    v.s.test = false;
    const off = await serverOn(v);
    await off.call("sap_look", {});
    await think();
    const refused = await off.call("sap_act", F8);
    expect(refused.text).toContain('"Test Run" is not chosen');
    expect(v.s.ran).toBe(false);
    await Promise.all([close(), off.close()]);
  });

  test("Test Run unticked right after the judge's read: Not run, F8 not sent", async () => {
    const w = report(false);
    const { call, close } = await serverOn(w);
    await call("sap_look", {});
    await think();
    w.after(() => (w.s.test = false));
    const r = await call("sap_act", F8);
    expect(r.error).toBe(true);
    expect(r.text).toContain("Not run: the screen changed after it was judged");
    expect(r.ops.some((o) => o.startsWith("act:"))).toBe(false);
    expect(w.s.ran).toBe(false);
    await close();
  });

  test("Execute (F8) turned Post (F8) right after the judge's read, same dynpro and title: Not run, F8 not sent", async () => {
    const w = report(false);
    const { call, close } = await serverOn(w);
    await call("sap_look", {});
    await think();
    w.after(() => (w.s.tip = "Post   (F8)"));
    const r = await call("sap_act", F8);
    expect(r.error).toBe(true);
    expect(r.text).toContain("Not run: the screen changed after it was judged");
    expect(w.s.ran).toBe(false);
    await close();
  });

  test("[Enter, F8], Test Run unticked after the read that follows Enter: F8 not sent", async () => {
    const w = report();
    const { call, close } = await serverOn(w);
    await call("sap_look", {});
    await think();
    w.onEnter(() => (w.s.test = false));
    const r = await call("sap_act", { actions: [{ do: "key", key: "Enter" }, F8] });
    expect(r.text).toContain("Ran 1 of 2 actions");
    expect(r.text).toContain("the screen changed after it was judged");
    expect(r.ops).toContain("act:key:0");
    expect(r.ops).not.toContain("act:key:8");
    expect(w.s.ran).toBe(false);
    await close();
  });
});

describe("GUARD, the SDK: the same check reads the screen whole, write off", () => {
  test("Test Run unticked right after the judge's read: refused, F8 not sent", async () => {
    const w = report();
    const sap = await connect({ surfaces: [w.surface], write: "off" });
    await sap.look();
    await think();
    w.after(() => (w.s.test = false));
    await expect(sap.key("F8")).rejects.toThrow("The screen changed after");
    expect(w.log.some((o) => o.startsWith("act:"))).toBe(false);
    expect(w.s.ran).toBe(false);
    await sap.close();
  });
});

describe("SapguiDriver.look: when a read serves again", () => {
  test("never for a look with fresh (the check right before an action): the screen is read whole", async () => {
    const w = world();
    const d = await w.surface.open({ id: SID, surface: "sapgui", where: "test" });
    await d.look({ compact: true });
    w.log.length = 0;
    await d.look({ compact: true, fresh: true });
    expect(w.log).toEqual(["screen"]);
  });
  const open = (w: ReturnType<typeof world>) => w.surface.open({ id: SID, surface: "sapgui", where: "test" });
  test("within 300 ms, nothing sent, the same screen: one info, no read", async () => {
    const w = world();
    const d = await open(w);
    await d.look({ compact: true });
    w.log.length = 0;
    await d.look({ compact: true });
    expect(w.log).toEqual(["info"]);
  });
  test("after a step was sent, or 300 ms on: read again", async () => {
    const w = world();
    const d = await open(w);
    await d.look({ compact: true });
    await d.act({ do: "key", key: 0 });
    w.log.length = 0;
    await d.look({ compact: true });
    expect(w.log).toEqual(["screen"]);
    await think();
    w.log.length = 0;
    await d.look({ compact: true });
    expect(w.log).toEqual(["screen"]);
  });
  test("a step the host failed counts as sent: it may have reached SAP GUI", async () => {
    const w = world();
    const d = await open(w);
    await d.look({ compact: true });
    w.s.fail = true;
    await expect(d.act({ do: "key", key: 0 })).rejects.toThrow();
    w.log.length = 0;
    await d.look({ compact: true });
    expect(w.log).toEqual(["screen"]);
  });
  test("the same screen, but busy, or with another window title: read again", async () => {
    for (const change of [(w: ReturnType<typeof world>) => (w.s.busy = true), (w: ReturnType<typeof world>) => (w.s.title = "Screen 100 (changed)")]) {
      const w = world();
      const d = await open(w);
      await d.look({ compact: true });
      change(w);
      w.log.length = 0;
      await d.look({ compact: true });
      expect(w.log).toEqual(["info", "screen"]);
    }
  });
});

describe("SapguiDriver.look: an info that times out", () => {
  test("is the look's answer: SAP GUI is not waited for twice", async () => {
    const log: string[] = [];
    let stuck = false;
    const scr = (): Screen => ({ transaction: "ZT", program: "ZPROG", screen: "100", language: "EN", activeWindow: "wnd[0]", windows: [{ id: "wnd[0]", title: "Screen 100", controls: [ctl("wnd[0]/tbar[0]/okcd", "GuiOkCodeField")] }] });
    const host: Transport = {
      async request<T>(op: string): Promise<T> {
        log.push(op);
        if (stuck) throw new HostTimeout("SAP GUI did not answer within 60 s");
        if (op === "screen") return scr() as T;
        throw new HostError(`UNKNOWN_OP: ${op}`);
      },
      close() {},
    };
    const d = await sapguiSurface({}, { platform: "win32", transport: host }).open({ id: SID, surface: "sapgui", where: "test" });
    await d.look({ compact: true });
    stuck = true;
    log.length = 0;
    await expect(d.look({ compact: true })).rejects.toThrow("did not answer");
    expect(log).toEqual(["info"]);
  });
});
