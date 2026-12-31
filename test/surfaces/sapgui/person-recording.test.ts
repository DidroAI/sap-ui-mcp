/**
 * Recording a person in SAP GUI for Windows (SAP-67): SAP GUI's own recorder, turned on by the host (ps/host-lib.ps1
 * record-start) and read at stop (record-stop), then imported. Here a small made-up SAP GUI plays the host; the
 * PowerShell side runs on the Windows CI job (e2e.mjs). No SAP GUI and no SAP data.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { policyFromEnv } from "../../../src/guard/guard.js";
import { resetMasker, useMasker } from "../../../src/mask/mask.js";
import { RecordingLost } from "../../../src/core/types.js";
import { Ledger, type LedgerEntry } from "../../../src/act/ledger.js";
import { parseTest } from "../../../src/view/format.js";
import { importVbs } from "../../../src/record/import-vbs.js";
import { Recorder } from "../../../src/record/recorder.js";
import { checkCode } from "../../../src/mcp/code-tools.js";
import { replay } from "../../../src/record/replay.js";
import { tidy } from "../../../src/record/tidy.js";
import { refuseUnmapped } from "../../../src/record/export/words.js";
import type { Control, Screen, Transport } from "../../../src/surfaces/sapgui/facts.js";
import { HostError, HostTimeout } from "../../../src/surfaces/sapgui/host.js";
import { RECORDING_REFUSAL, sapguiSurface } from "../../../src/surfaces/sapgui/index.js";
import { createServer } from "../../../src/mcp/server.js";
import { tempDirs } from "../../helpers/tmp.js";

const tmp = tempDirs();
const off = policyFromEnv({ SAP_WRITE: "off" });
const SECRET = "Synthetic-Pw-1";

/** The lines SAP GUI's recorder starts every script with. */
const HEADER = [
  "If Not IsObject(application) Then",
  '   Set SapGuiAuto  = GetObject("SAPGUI")',
  "   Set application = SapGuiAuto.GetScriptingEngine",
  "End If",
  "If Not IsObject(connection) Then",
  "   Set connection = application.Children(0)",
  "End If",
  "If Not IsObject(session) Then",
  "   Set session    = connection.Children(0)",
  "End If",
  "If IsObject(WScript) Then",
  '   WScript.ConnectObject session,     "on"',
  '   WScript.ConnectObject application, "on"',
  "End If",
  'session.findById("wnd[0]").resizeWorkingPane 89,13,false',
];
const line = (id: string, what: string) => `session.findById("${id}").${what}`;
const OKCD = "wnd[0]/tbar[0]/okcd";
const KUNNR = "wnd[0]/usr/ctxtZORD-KUNNR";

/** DD.MM.YYYY, `days` after today: a date as SAP GUI shows it. */
const dayAfter = (days: number) => {
  const d = new Date(Date.now() + days * 86_400_000);
  return `${String(d.getDate()).padStart(2, "0")}.${String(d.getMonth() + 1).padStart(2, "0")}.${d.getFullYear()}`;
};

/**
 * ZA01: screen 100 (customer) -> Enter -> 200 -> Ctrl+S saves and is back on 100. Screen 200 shows the requested
 * delivery date SAP sets from the day (`shift`: the days since the recording). /o<transaction> opens another window.
 */
function world() {
  const s = { transaction: "SESSION_MANAGER", screen: "100", customer: "", status: "", saved: 0, shift: 0 };
  /** The windows opened with /o, after ses[0]. */
  const others: { id: string; busy: boolean; transaction: string; sessionNumber: number; windows: { id: string; title: string }[] }[] = [];
  const asked: string[] = [];
  /** The script SAP GUI writes: on disk from record-start to record-stop, as in %APPDATA%. */
  const disk = new Map<string, string[]>();
  let on: string | undefined;
  let stopAnswer: (() => unknown) | undefined;
  const screen = (): Screen => {
    const f = (id: string, label: string, text: string, changeable: boolean): Control => ({ id, type: "GuiCTextField", name: id.slice(id.lastIndexOf("ctxt") + 4), label, text, changeable });
    const controls: Control[] = [{ id: OKCD, type: "GuiOkCodeField", name: "okcd", text: "", changeable: true }];
    if (s.transaction === "ZA01") controls.push(f(KUNNR, "Customer", s.customer, s.screen === "100"));
    if (s.transaction === "ZA01" && s.screen === "200") controls.push(f("wnd[0]/usr/ctxtZORD-KETDAT", "Req. deliv.date", dayAfter(s.shift + 1), true));
    if (s.transaction === "ZA01" && s.screen === "200") controls.push({ id: "wnd[0]/tbar[0]/btn[11]", type: "GuiButton", name: "btn[11]", text: "Save", tip: "Save   (Ctrl+S)", changeable: true });
    controls.push({ id: "wnd[0]/sbar", type: "GuiStatusbar", name: "sbar", text: s.status, messageType: s.status ? "S" : "" });
    return {
      transaction: s.transaction, program: s.transaction === "ZA01" ? "SAPMZA01" : "SAPLSMTR_NAVIGATION", screen: s.screen, system: "ABA", client: "800", language: "EN", activeWindow: "wnd[0]",
      windows: [{ id: "wnd[0]", title: s.transaction === "ZA01" ? (s.screen === "100" ? "Create Order: Initial Screen" : "Create Order: Overview") : "SAP Easy Access", controls }],
    };
  };
  const run = (a: Record<string, unknown>) => {
    s.status = "";
    const other = a.do === "okcode" ? /^\/o(\w+)$/i.exec(String(a.value))?.[1]?.toUpperCase() : undefined;
    if (other) {
      const n = others.length + 1;
      others.push({ id: `/app/con[0]/ses[${n}]`, busy: false, transaction: other, sessionNumber: n + 1, windows: [{ id: "wnd[0]", title: other === "ZA03" ? "Display Order: Initial Screen" : other }] });
    } else if (a.do === "okcode") Object.assign(s, { transaction: String(a.value).slice(2).toUpperCase() || "SESSION_MANAGER", screen: "100", customer: "" });
    else if (a.do === "set") s.customer = String(a.value);
    else if (a.do === "key" && a.key === 0) s.screen = "200";
    else if (a.do === "key" && a.key === 3) s.screen = "100";
    else if (a.do === "key" && a.key === 11) Object.assign(s, { screen: "100", customer: "", status: `Order ${50000 + ++s.saved} has been saved` });
  };
  /** What the recording's own host was asked (watchPerson opens one per recording). */
  const recAsked: string[] = [];
  let recClosed = 0;
  const host: Transport = {
    async request<T>(op: string, params: Record<string, unknown> = {}): Promise<T> {
      asked.push(op);
      return answer<T>(op, params);
    },
    close() {},
  };
  const recHost = (): Transport => ({
    async request<T>(op: string, params: Record<string, unknown> = {}): Promise<T> {
      recAsked.push(op);
      return answer<T>(op, params);
    },
    close() {
      recClosed++;
    },
  });
  async function answer<T>(op: string, params: Record<string, unknown>): Promise<T> {
    if (op === "screen") return screen() as T;
    if (op === "info") return { id: "/app/con[0]/ses[0]", busy: false, system: "ABA", client: "800", transaction: s.transaction, sessionNumber: 1, windows: [{ id: "wnd[0]", title: "t" }] } as T;
    if (op === "sessions") return { active: "/app/con[0]/ses[0]", connections: [{ id: "/app/con[0]", description: "DEM", disabledByServer: false, sessions: [{ id: "/app/con[0]/ses[0]", busy: false, system: "ABA", client: "800", transaction: s.transaction, sessionNumber: 1 }, ...others] }] } as T;
    if (op === "describe") return { found: false } as T;
    if (op === "record-start") {
      if (on) throw new HostError("RECORDING: SAP GUI already records a script in this session");
      on = "SAPUI1X0A1B2C3D.VBS";
      disk.set(on, [...HEADER]);
      return { file: on } as T;
    }
    if (op === "record-stop") {
      const file = String(params.file);
      if (stopAnswer) {
        const r = stopAnswer();
        if (r !== undefined) return r as T;
      }
      const vbs = disk.get(file);
      disk.delete(file);
      const mine = on === file;
      on = undefined;
      return (mine && vbs ? { lost: false, vbs: Buffer.from(vbs.join("\r\n")).toString("base64") } : { lost: true }) as T;
    }
    if (op === "act") {
      if (on) throw new HostError("RECORDING: SAP GUI is recording a person in this session");
      run(params.action as Record<string, unknown>);
      return { done: true } as T;
    }
    throw new HostError(`UNKNOWN_OP: ${op}`);
  }
  const surface = sapguiSurface({ SAP_WRITE: "off" }, { platform: "win32", transport: host, watchTransport: host, recordTransport: recHost });
  const info = { id: "sapgui:/app/con[0]/ses[0]", surface: "sapgui" as const, where: "test", system: "ABA", client: "800", transaction: "SESSION_MANAGER" };
  /** The person does `a`; SAP GUI writes `lines`. */
  const person = (a: Record<string, unknown> | undefined, ...lines: string[]) => {
    if (a) run(a);
    disk.get(on ?? "")?.push(...lines);
  };
  return {
    s, asked, recAsked, recClosed: () => recClosed, disk, person, surface, info, others,
    open: () => surface.open(info),
    /** The host was killed: its successor knows no recording. SAP GUI stopped with it; the file stays. */
    restart: () => (on = undefined),
    answerStop: (f: () => unknown) => (stopAnswer = f),
  };
}

/** ZA01 by hand, saved. */
function saveByHand(w: ReturnType<typeof world>) {
  w.person({ do: "okcode", value: "/nZA01" }, line(OKCD, 'text = "/nza01"'), line("wnd[0]", "sendVKey 0"));
  w.person({ do: "set", value: "2200" }, line(KUNNR, 'text = "2200"'), line(KUNNR, "caretPosition = 4"));
  w.person({ do: "key", key: 0 }, line("wnd[0]", "sendVKey 0"));
  w.person({ do: "key", key: 11 }, line("wnd[0]", "sendVKey 11"));
}

async function recorderIn() {
  const dir = await tmp("saprec-sapgui-");
  return { dir, recorder: new Recorder({ dir, auto: false, by: "test", pollMs: 5 }) };
}
const everything = (dir: string) => readdirSync(dir).map((f) => readFileSync(join(dir, f), "utf8")).join("\n");
const failed = async (p: Promise<unknown>): Promise<Error> => p.then(() => { throw new Error("did not fail"); }, (e: Error) => e);

describe("a person recording in SAP GUI", () => {
  test("SAP GUI's recorder is on from start to stop; its script becomes the steps, and is gone", async () => {
    const w = world();
    const { dir, recorder } = await recorderIn();
    const d = await w.open();
    const said = await recorder.watch(d, w.info, "by hand", { busy: () => false });
    // The recording has a host of its own: the session's host is asked nothing about it.
    expect(w.recAsked).toContain("record-start");
    expect(w.asked).not.toContain("record-start");
    expect(said).toContain("Recording a person on sapgui ABA/800");
    expect(said).toContain("in the SAP GUI window");
    expect(said).toContain("every server of this package refuses an agent's action in this session");
    expect(said).not.toContain("browser");
    expect(recorder.watching).toBe(true);
    expect(recorder.status()).toContain("read at stop");
    saveByHand(w);
    const r = await recorder.stop();
    expect(w.disk.size).toBe(0);
    const t = parseTest(readFileSync(join(dir, "by-hand.saptest.json"), "utf8"));
    expect(t.recorded).toMatchObject({ actor: "person", surface: "sapgui" });
    expect(t.steps.map((s) => s.action)).toEqual([
      { do: "okcode", value: "/nza01" },
      { do: "set", id: KUNNR, value: "2200" },
      { do: "key", key: 0 },
      { do: "key", key: 11 },
    ]);
    expect(t.steps.every((s) => s.observed === true)).toBe(true);
    // When each step was done is not known: not said.
    expect(t.steps.some((s) => s.at !== undefined)).toBe(false);
    expect(t.steps.at(-1)?.after).toMatchObject({ transaction: "ZA01", screen: "100", status: { type: "S", text: "Order 50001 has been saved" } });
    expect(r.text).toContain('Recorded "by hand" (4 steps)');
    expect(recorder.watching).toBe(false);
    expect(w.asked).not.toContain("record-stop");
    expect(w.recClosed()).toBe(1);
  });

  test("checks are proposed at stop from the last screen, the document number too", async () => {
    const w = world();
    const { recorder } = await recorderIn();
    await recorder.watch(await w.open(), w.info, "checks", { busy: () => false });
    saveByHand(w);
    const { test: t, text } = await recorder.stop();
    expect(t.proposed).toContainEqual({ step: 4, capture: { var: "order", from: "status", pattern: "Order (\\d+)" }, value: "50001" });
    expect(t.proposed).toContainEqual({ step: 4, expect: { check: "transaction", op: "equals", value: "ZA01" } });
    expect(text).toContain("Proposed checks, not added yet");
    await recorder.accept("checks", "all");
    expect((await recorder.load("checks")).steps[3]?.capture).toHaveLength(1);
  });

  test("a date SAP fills from the day is proposed as a date, not as that day: accepted, it passes on another day (SAP-225 R)", async () => {
    const w = world();
    const { recorder } = await recorderIn();
    const d = await w.open();
    await recorder.watch(d, w.info, "dated", { busy: () => false });
    w.person({ do: "okcode", value: "/nZA01" }, line(OKCD, 'text = "/nza01"'), line("wnd[0]", "sendVKey 0"));
    w.person({ do: "set", value: "2200" }, line(KUNNR, 'text = "2200"'));
    w.person({ do: "key", key: 0 }, line("wnd[0]", "sendVKey 0"));
    const { text } = await recorder.stop();
    const tomorrow = dayAfter(1);
    expect(text).toContain(`field "Req. deliv.date" (ZORD-KETDAT) is a date after step 3 (not "${tomorrow}": no step typed it there, and SAP may set it from the day it runs)`);
    expect(text).not.toContain(`is "${tomorrow}"`);
    await recorder.accept("dated", "all");
    const t = await recorder.load("dated");
    expect(t.steps[2]?.expect?.find((c) => c.id?.endsWith("KETDAT"))).toMatchObject({ op: "matches", value: "^\\d{2}\\.\\d{2}\\.\\d{4}$" });
    // Five days later, SAP sets another date: the checks still hold.
    w.s.shift = 5;
    await d.act({ do: "okcode", value: "/n" });
    const r = await replay(d, off, t, { pollMs: 5 });
    expect(r.steps.flatMap((x) => x.failures)).toEqual([]);
    expect(r.passed).toBe(true);
  });

  test("the save recorded stops the replay as PREPARED with writes off, and runs with writes on", async () => {
    const w = world();
    const { recorder } = await recorderIn();
    const d = await w.open();
    await recorder.watch(d, w.info, "save", { busy: () => false });
    saveByHand(w);
    const { test: t } = await recorder.stop();
    const saved = w.s.saved;
    const r = await replay(d, off, t, { pollMs: 5 });
    expect(r.steps.map((s) => s.outcome)).toEqual(["pass", "pass", "pass", "prepared"]);
    expect(r.prepared?.step).toBe(4);
    expect(r.passed).toBe(false);
    expect(w.s.saved).toBe(saved);
    const on = await replay(d, policyFromEnv({ SAP_WRITE: "on" }), t, { pollMs: 5 });
    expect(on.steps.at(-1)?.outcome).toBe("pass");
    expect(w.s.saved).toBe(saved + 1);
  });

  test("a password typed while recording is in no file, answer or ledger line; its step says so", async () => {
    const w = world();
    const { dir, recorder } = await recorderIn();
    const ledgerDir = await tmp("saprec-sapgui-ledger-");
    const d = new Ledger(ledgerDir, "mcp", undefined, {}).watch(await w.open());
    await recorder.watch(d, w.info, "pw", { busy: () => false });
    w.person({ do: "okcode", value: "/nZA01" }, line(OKCD, 'text = "/nza01"'), line("wnd[0]", "sendVKey 0"));
    // A password field; one with a namespace in its name; a line that cannot be read; a field named as a secret; a list cell.
    w.person(undefined, line("wnd[0]/usr/pwdZPW-NEW", `text = "${SECRET}"`), line("wnd[0]/usr/pwd/ZNS/PW", `text = "${SECRET}"`), line("wnd[0]/usr/pwdZPW-OLD", `text = "${SECRET}" <> 2`));
    w.person(undefined, line("wnd[0]/usr/txtZ-TOKEN", `text = "${SECRET}"`), line("wnd[0]/usr/txt[34,10]", `text = "${SECRET}"`));
    w.person({ do: "key", key: 0 }, line("wnd[0]", "sendVKey 0"));
    const { text } = await recorder.stop();
    const t = await recorder.load("pw");
    const ledger = everything(ledgerDir);
    for (const out of [everything(dir), text, ledger]) expect(out).not.toContain(SECRET);
    expect(JSON.stringify(t.steps)).toContain("wnd[0]/usr/pwdZPW-NEW");
    expect(t.steps.find((s) => s.note?.includes("password"))?.note).toContain("not recorded");
    expect(t.steps.some((s) => s.action?.do === "set" && /pwd/.test(String(s.action.id)))).toBe(false);
    expect(t.steps.filter((s) => s.action?.do === "set").map((s) => /^\$\{\w+\}$/.test(String(s.action?.value)))).toEqual([true, true]);
    const lines = ledger.trim().split("\n").map((l) => JSON.parse(l) as LedgerEntry);
    expect(lines.every((l) => l.via === "person")).toBe(true);
    // Not rated and not placed: the ledger says neither.
    expect(lines.some((l) => l.risk !== undefined || l.transaction !== undefined)).toBe(false);
  });

  test("a value typed into a field SAP_MASK_FIELDS lists is a variable the replay asks for", async () => {
    useMasker({ SAP_MASK_FIELDS: "ZORD-KUNNR" });
    try {
      const w = world();
      const { dir, recorder } = await recorderIn();
      await recorder.watch(await w.open(), w.info, "mask", { busy: () => false });
      w.person({ do: "okcode", value: "/nZA01" }, line(OKCD, 'text = "/nza01"'), line("wnd[0]", "sendVKey 0"));
      w.person({ do: "set", value: "Miller-77" }, line(KUNNR, 'text = "Miller-77"'));
      w.person({ do: "key", key: 0 }, line("wnd[0]", "sendVKey 0"));
      const { test: t } = await recorder.stop();
      expect(t.steps[1]?.action?.value).toBe("${masked}");
      expect(everything(dir)).not.toContain("Miller-77");
    } finally {
      resetMasker();
    }
  });

  test("a field SAP_MASK_FIELDS lists by its label, which the script does not have: the value is in no file, answer or ledger line", async () => {
    const TYPED = "Miller-77";
    // With the field on the last screen (the label is read then), and with the screen left before stop.
    for (const leave of [true, false]) {
      useMasker({ SAP_MASK_FIELDS: "Customer" });
      try {
        const w = world();
        const { dir, recorder } = await recorderIn();
        const ledgerDir = await tmp("saprec-sapgui-ledger-");
        const d = new Ledger(ledgerDir, "mcp", undefined, {}).watch(await w.open());
        await recorder.watch(d, w.info, "label", { busy: () => false });
        w.person({ do: "okcode", value: "/nZA01" }, line(OKCD, 'text = "/nza01"'), line("wnd[0]", "sendVKey 0"));
        w.person({ do: "set", value: TYPED }, line(KUNNR, `text = "${TYPED}"`));
        w.person(undefined, line("wnd[0]/usr/cmbZORD-LAND", `key = "${TYPED}"`), line("wnd[0]/usr/ctxtZORD-VKORG", 'text = ""'));
        w.person({ do: "key", key: 0 }, line("wnd[0]", "sendVKey 0"));
        if (leave) w.person({ do: "okcode", value: "/n" }, line(OKCD, 'text = "/n"'), line("wnd[0]", "sendVKey 0"));
        const { test: t, text } = await recorder.stop();
        for (const out of [everything(dir), text, everything(ledgerDir)]) expect(out).not.toContain(TYPED);
        expect(t.steps[1]?.action?.value).toBe("${masked}");
        expect(t.steps[2]?.action?.key).toBe("${masked_2}");
        // Clearing a field types nothing.
        expect(t.steps[3]?.action?.value).toBe("");
        if (leave) expect(t.variables.masked?.description).toContain("may list by its label");
      } finally {
        resetMasker();
      }
    }
  });

  test("two values typed into a listed field are a variable each; one typed twice stays one (SAP-43 R)", async () => {
    useMasker({ SAP_MASK_FIELDS: "ZORD-KUNNR" });
    try {
      const w = world();
      const { dir, recorder } = await recorderIn();
      await recorder.watch(await w.open(), w.info, "two", { busy: () => false });
      w.person({ do: "okcode", value: "/nZA01" }, line(OKCD, 'text = "/nza01"'), line("wnd[0]", "sendVKey 0"));
      for (const v of ["Miller-77", "Smith-88", "Miller-77"]) w.person({ do: "set", value: v }, line(KUNNR, `text = "${v}"`));
      w.person({ do: "key", key: 0 }, line("wnd[0]", "sendVKey 0"));
      const { test: t, text } = await recorder.stop();
      expect(t.steps.slice(1, 4).map((x) => x.action?.value)).toEqual(["${masked}", "${masked_2}", "${masked}"]);
      expect(Object.keys(t.variables)).toEqual(["masked", "masked_2"]);
      for (const out of [everything(dir), text]) expect(out).not.toMatch(/Miller-77|Smith-88/);
      // The replay types each value where it was typed.
      const d = await w.open();
      const r = await replay(d, off, t, { pollMs: 5, variables: { masked: "A-1", masked_2: "B-2" } });
      expect(r.steps.map((x) => x.outcome)).toEqual(["pass", "pass", "pass", "pass", "pass"]);
      expect(w.s.customer).toBe("A-1");
    } finally {
      resetMasker();
    }
  });

  test("without SAP_MASK_FIELDS typed values stay as typed", async () => {
    const w = world();
    const { recorder } = await recorderIn();
    await recorder.watch(await w.open(), w.info, "plain", { busy: () => false });
    saveByHand(w);
    expect((await recorder.stop()).test.steps[1]?.action?.value).toBe("2200");
  });

  test("the cursor on a row is a step before the button or key that acts there", () => {
    const actions = (...lines: string[]) => importVbs(lines.join("\n"), { name: "x", at: "", recorded: true }).test.steps.map((s) => s.unmapped ?? s.action);
    const CELL = "wnd[0]/usr/tblSAPMZA01TC/ctxtZORD-MATNR[1,3]";
    const LIST = "wnd[1]/usr/lbl[5,12]";
    const DELE = "wnd[0]/usr/btnBT_DELE";
    const focus = (id: string) => ({ do: "focus", id });
    expect(actions(line(CELL, "setFocus"), line(CELL, "caretPosition = 2"), line(DELE, "press"))).toEqual([focus(CELL), { do: "press", id: DELE }]);
    // A hit list: Enter takes the row the cursor is on.
    expect(actions(line(LIST, "setFocus"), line("wnd[1]", "sendVKey 0"))).toEqual([focus(LIST), { do: "key", key: 0 }]);
    expect(actions(line(LIST, "setFocus"), line(OKCD, 'text = "=DELE"'), line("wnd[0]", "sendVKey 0"))).toEqual([focus(LIST), { do: "okcode", value: "=DELE" }]);
    // Not needed: F2 and F4 name the cell; a value goes to its own field; /n leaves the screen; a field is no row.
    expect(actions(line(LIST, "setFocus"), line("wnd[1]", "sendVKey 2"))).toEqual([{ do: "dblclick", id: LIST }]);
    expect(actions(line(CELL, "setFocus"), line(KUNNR, 'text = "1"'))).toEqual([{ do: "set", id: KUNNR, value: "1" }]);
    expect(actions(line(CELL, "setFocus"), line(OKCD, 'text = "/n"'), line("wnd[0]", "sendVKey 0"))).toEqual([{ do: "okcode", value: "/n" }]);
    expect(actions(line(KUNNR, "setFocus"), line(DELE, "press"))).toEqual([{ do: "press", id: DELE }]);
  });

  test("a grid's new row without its column keeps the column; a cursor half known stops the replay", () => {
    const G = "wnd[0]/usr/cntlG/shellcont/shell";
    const actions = (...lines: string[]) => importVbs(lines.join("\n"), { name: "x", at: "", recorded: true }).test.steps.map((s) => s.unmapped ?? s.action);
    const cell = (row: number) => ({ do: "grid", id: G, row, col: "VBELN", how: "cell" });
    const button = (b: string) => ({ do: "toolbar", id: G, button: b });
    const DELE = line(G, 'pressToolbarButton "DELE"');
    expect(actions(line(G, 'setCurrentCell 1,"VBELN"'), line(G, 'pressToolbarButton "DETAIL"'), line(G, "currentCellRow = 4"), DELE)).toEqual([cell(1), button("DETAIL"), cell(4), button("DELE")]);
    expect(actions(line(G, "currentCellRow = 4"), DELE)).toEqual([`the cursor on ${G}, its column not said`, button("DELE")]);
    expect(actions(line(G, 'currentCellColumn = "VBELN"'), DELE)).toEqual([`the cursor on ${G}, its row not said`, button("DELE")]);
    // Another transaction's grid may have the same id: its column is not taken.
    expect(actions(line(G, 'setCurrentCell 1,"VBELN"'), line(OKCD, 'text = "/nZA02"'), line("wnd[0]", "sendVKey 0"), line(G, "currentCellRow = 4"), DELE).slice(2)).toEqual([`the cursor on ${G}, its column not said`, button("DELE")]);
    // Moved last, and nothing done there.
    expect(actions(line("wnd[0]", "sendVKey 8"), line(G, "currentCellRow = 4"))).toEqual([{ do: "key", key: 8 }]);
  });

  test("a click on a column's header, then Total: the column selected and the button, and no step a replay stops at", () => {
    const G = "wnd[0]/usr/cntlG/shellcont/shell";
    const actions = (...lines: string[]) => importVbs(lines.join("\n"), { name: "x", at: "", recorded: true }).test.steps.map((s) => s.unmapped ?? s.action);
    const column = (col: string) => ({ do: "grid", id: G, col, how: "select" });
    const TOTAL = line("wnd[0]/tbar[1]/btn[30]", "press");
    const total = { do: "press", id: "wnd[0]/tbar[1]/btn[30]" };
    expect(actions(line(G, 'setCurrentCell -1,"NETWR"'), line(G, 'selectColumn "NETWR"'), TOTAL)).toEqual([column("NETWR"), total]);
    expect(actions(line(G, 'setCurrentCell 1,"NETWR"'), line(G, 'selectedRows = "1"'), line(G, "currentCellRow = -1"), line(G, 'selectColumn "NETWR"'), TOTAL)).toEqual([{ do: "grid", id: G, row: 1, col: "NETWR", how: "select" }, column("NETWR"), total]);
    // Two headers, the second with Ctrl: SAP GUI's selectColumn adds, and so does the step at replay.
    expect(actions(line(G, 'setCurrentCell -1,"KWMENG"'), line(G, 'selectColumn "KWMENG"'), line(G, 'currentCellColumn = "NETWR"'), line(G, 'selectColumn "NETWR"'), TOTAL)).toEqual([column("KWMENG"), column("NETWR"), total]);
    // The cursor on a header and nothing selected there: no action puts it there, so a replay stops.
    expect(actions(line(G, 'setCurrentCell -1,"NETWR"'), TOTAL)).toEqual([`the cursor on a column header of ${G}`, total]);
    expect(actions(line(G, 'currentCellColumn = "NETWR"'), line(G, "currentCellRow = -1"), TOTAL)).toEqual([`the cursor on a column header of ${G}`, total]);
    expect(actions(line(G, 'setCurrentCell -1,"NETWR"'), line(G, "doubleClickCurrentCell"), TOTAL)).toEqual([`doubleClickCurrentCell on ${G}`, total]);
    // Moved to a header last, and nothing done there.
    expect(actions(TOTAL, line(G, 'setCurrentCell -1,"NETWR"'))).toEqual([total]);
  });

  test("a save by hand is known as one: tidy keeps its visit, and code may hold it", async () => {
    const w = world();
    const { recorder } = await recorderIn();
    await recorder.watch(await w.open(), w.info, "kept", { busy: () => false });
    saveByHand(w);
    w.person({ do: "okcode", value: "/nZA01" }, line(OKCD, 'text = "/nza01"'), line("wnd[0]", "sendVKey 0"));
    const { test: t } = await recorder.stop();
    expect(t.steps.map((s) => s.risk)).toEqual([undefined, undefined, undefined, "commit", undefined]);
    // Only the last screen is known: that it was saved is not said.
    expect(t.steps.some((s) => s.wrote !== undefined)).toBe(false);
    expect(tidy(t).removed).toEqual([]);
    const code = 'import { test } from "sap-ui-automation/test";\ntest("t", async ({ sap }) => {\n  await sap.key(11);\n});\n';
    expect((await checkCode(code, t)).problems.join()).not.toContain("may write");
    // A recording with no save still has no write.
    const none = { ...t, steps: t.steps.filter((s) => s.risk !== "commit") };
    expect((await checkCode(code, none)).problems.join()).toContain("has no write");
    // A save by a menu is not known as one: the visit is kept, as nothing rated its steps.
    expect(tidy({ ...t, steps: t.steps.map((s) => (s.risk ? { action: { do: "select", id: "wnd[0]/mbar/menu[0]/menu[3]" }, observed: true as const } : s)) }).removed).toEqual([]);
  });

  test("a password typed last, with no step after it, is noted on the step before", () => {
    const { test: t } = importVbs([line("wnd[0]", "sendVKey 0"), line("wnd[0]/usr/pwdZPW", `text = "${SECRET}"`)].join("\n"), { name: "x", at: "", recorded: true });
    expect(t.steps).toHaveLength(1);
    expect(t.steps[0]?.note).toContain("wnd[0]/usr/pwdZPW");
    expect(JSON.stringify(t)).not.toContain(SECRET);
  });

  test("a double-click after a line that cannot be mapped is not joined to the row selected before it", () => {
    const G = "wnd[0]/usr/cntlG/shellcont/shell";
    const vbs = [line(G, 'setCurrentCell 1,"A"'), line(G, 'selectedRows = "1"'), line(G, "contextMenu"), line(G, "doubleClickCurrentCell"), line(G, 'pressToolbarContextButton "&X"'), line(OKCD, 'text = "/n"')];
    const { test: t } = importVbs(vbs.join("\n"), { name: "x", at: "", recorded: true });
    expect(t.steps.map((s) => s.unmapped ?? s.action)).toEqual([
      { do: "grid", id: G, row: 1, col: "A", how: "select" },
      `contextMenu on ${G}`,
      `doubleClickCurrentCell on ${G}`,
      `pressToolbarContextButton on ${G}, no entry chosen`,
      "a command typed into the command field and not sent with Enter",
    ]);
  });

  test("what cannot be mapped is a step a replay and an export stop at, without its content", async () => {
    const w = world();
    const { recorder } = await recorderIn();
    const d = await w.open();
    await recorder.watch(d, w.info, "grid", { busy: () => false });
    const GRID = "wnd[0]/usr/cntlG/shellcont/shell";
    w.person({ do: "okcode", value: "/nZA01" }, line(OKCD, 'text = "/nza01"'), line("wnd[0]", "sendVKey 0"));
    w.person(undefined, line(GRID, "firstVisibleRow = 12"), line(GRID, 'modifyCell 0,"NAME","Private text"'), line("wnd[0]", "sendVKey 0"));
    const { test: t, text } = await recorder.stop();
    // A grid's scrolling is no step, as in Web GUI: the replay scrolls to the row it acts on (a look may scroll it too).
    expect(t.steps.map((s) => s.action?.do ?? s.unmapped)).toEqual(["okcode", `modifyCell on ${GRID}`, "key"]);
    expect(t.steps[1]?.note).toContain("SAP GUI");
    expect(JSON.stringify(t) + text).not.toContain("Private text");
    const r = await replay(d, off, t, { pollMs: 5 });
    expect(r.steps[1]?.outcome).toBe("fail");
    expect(r.steps[1]?.failures.join()).toContain("SAP GUI's recorder wrote");
    expect(() => refuseUnmapped(t)).toThrow("SAP GUI's recorder wrote");
  });

  test("a host that restarted meanwhile: the recording is lost, said so, and the raw script is deleted", async () => {
    const w = world();
    const { dir, recorder } = await recorderIn();
    const d = await w.open();
    const notes: string[] = [];
    recorder.onChange((n) => notes.push(n.state));
    await recorder.watch(d, w.info, "lost", { busy: () => false });
    w.person(undefined, line("wnd[0]/usr/pwdZPW", `text = "${SECRET}"`));
    w.restart();
    const e = await failed(recorder.stop());
    expect(e).toBeInstanceOf(RecordingLost);
    expect(e.message).toContain('"lost" is lost');
    expect(e.message).toContain("restarted");
    expect(e.message).toContain("Start it again");
    expect(e.message).not.toContain(SECRET);
    expect(w.disk.size).toBe(0);
    // The recording is over: no empty file under its name, and a new one can start.
    expect(recorder.recording).toBe(false);
    expect(recorder.watching).toBe(false);
    expect(notes).toEqual(["on", "off"]);
    expect(existsSync(join(dir, "lost.saptest.json"))).toBe(false);
    await recorder.watch(d, w.info, "lost", { busy: () => false });
    expect(recorder.recording).toBe(true);
  });

  test("a stop SAP GUI does not answer: asked again, so the new host deletes the script; the recording is lost", async () => {
    const w = world();
    const { recorder } = await recorderIn();
    await recorder.watch(await w.open(), w.info, "hang", { busy: () => false });
    let n = 0;
    w.answerStop(() => {
      if (n++) return undefined;
      w.restart();
      throw new HostTimeout("SAP GUI did not answer within 60 s");
    });
    expect(await failed(recorder.stop())).toBeInstanceOf(RecordingLost);
    expect(n).toBe(2);
    expect(w.disk.size).toBe(0);
  });

  test("a session that is busy or stopped at a breakpoint: not stopped, the recording stays on", async () => {
    const w = world();
    const { recorder } = await recorderIn();
    await recorder.watch(await w.open(), w.info, "busy", { busy: () => false });
    saveByHand(w);
    let busy = true;
    w.answerStop(() => {
      if (busy) throw new HostError("BUSY: the session is still busy with its last step");
      return undefined;
    });
    expect((await failed(recorder.stop())).message).toContain("busy");
    expect(recorder.watching).toBe(true);
    // SAP GUI still records: its host stays.
    expect(w.recClosed()).toBe(0);
    busy = false;
    expect((await recorder.stop()).test.steps).toHaveLength(4);
    expect(w.recClosed()).toBe(1);
  });

  test("a script the host could not delete, or a recorder stopped by hand, is said", async () => {
    const w = world();
    const { recorder } = await recorderIn();
    await recorder.watch(await w.open(), w.info, "left", { busy: () => false });
    w.answerStop(() => ({ lost: false, early: true, left: true, vbs: Buffer.from(line("wnd[0]", "sendVKey 3")).toString("base64") }));
    const { text } = await recorder.stop();
    expect(text).toContain("%APPDATA%\\SAP\\SAP GUI\\Scripts\\SAPUI1X0A1B2C3D.VBS");
    expect(text).toContain("already been stopped");
  });

  test("SAP GUI's recorder stopped by hand: the screen of what was done since is not the last step's", async () => {
    const w = world();
    const { recorder } = await recorderIn();
    await recorder.watch(await w.open(), w.info, "early", { busy: () => false });
    const vbs = Buffer.from([line(OKCD, 'text = "/nza01"'), line("wnd[0]", "sendVKey 0")].join("\r\n")).toString("base64");
    w.answerStop(() => ({ lost: false, early: true, vbs }));
    saveByHand(w);
    const { test: t, text } = await recorder.stop();
    expect(t.steps).toHaveLength(1);
    expect(t.steps[0]?.after).toBeUndefined();
    expect(t.proposed).toBeUndefined();
    expect(text).not.toContain("50001");
    expect(text).toContain("no check is proposed");
  });

  test("work in a window opened with /o is not in SAP GUI's script: stop says so and names the window (SAP-67 S)", async () => {
    const w = world();
    const { recorder } = await recorderIn();
    await recorder.watch(await w.open(), w.info, "two windows", { busy: () => false });
    w.person({ do: "okcode", value: "/nZA01" }, line(OKCD, 'text = "/nza01"'), line("wnd[0]", "sendVKey 0"));
    w.person({ do: "okcode", value: "/oZA03" }, line(OKCD, 'text = "/oza03"'), line("wnd[0]", "sendVKey 0"));
    // What the person does in the new window goes to its own session: no line of the script.
    const { test: t, text } = await recorder.stop();
    expect(t.steps.map((x) => x.action?.value)).toEqual(["/nza01", "/oza03"]);
    expect(text).toContain('Not recorded: what was done in another SAP GUI window, "Display Order: Initial Screen" (ses[1], ZA03), opened by step 2 (/oza03).');
    expect(text).toContain("only the window it was started in");
    expect(t.steps[1]?.note).toContain("another window");
  });

  test("a window opened during the recording without /o, and a /o window closed before stop, are said too (SAP-67 S)", async () => {
    // Opened from the menu (System > Create Session): no line of the script, the window is there at stop.
    let w = world();
    let { recorder } = await recorderIn();
    await recorder.watch(await w.open(), w.info, "menu", { busy: () => false });
    w.person({ do: "okcode", value: "/nZA01" }, line(OKCD, 'text = "/nza01"'), line("wnd[0]", "sendVKey 0"));
    w.others.push({ id: "/app/con[0]/ses[1]", busy: false, transaction: "SESSION_MANAGER", sessionNumber: 2, windows: [{ id: "wnd[0]", title: "SAP Easy Access" }] });
    let text = (await recorder.stop()).text;
    expect(text).toContain('Not recorded: what was done in another SAP GUI window, "SAP Easy Access" (ses[1], SESSION_MANAGER), opened during the recording.');
    // Opened with /o and closed again: the step that opened it is named.
    w = world();
    ({ recorder } = await recorderIn());
    await recorder.watch(await w.open(), w.info, "closed", { busy: () => false });
    w.person({ do: "okcode", value: "/oZA03" }, line(OKCD, 'text = "/oza03"'), line("wnd[0]", "sendVKey 0"));
    w.others.length = 0;
    text = (await recorder.stop()).text;
    expect(text).toContain("Not recorded: what was done in the window opened by step 1 (/oza03).");
    // With SAP_MASK_FIELDS set, by its session and transaction: the masker never read that window's title.
    useMasker({ SAP_MASK_FIELDS: "ZORD-KUNNR" });
    try {
      w = world();
      ({ recorder } = await recorderIn());
      await recorder.watch(await w.open(), w.info, "masked", { busy: () => false });
      w.person({ do: "okcode", value: "/oZA03" }, line(OKCD, 'text = "/oza03"'), line("wnd[0]", "sendVKey 0"));
      for (const o of w.others) o.windows = [{ id: "wnd[0]", title: "Display Order 70001 of Miller-77" }];
      text = (await recorder.stop()).text;
      expect(text).toContain("Not recorded: what was done in another SAP GUI window, ses[1] (ZA03), opened by step 1 (/oza03).");
      expect(text).not.toMatch(/70001|Miller-77/);
    } finally {
      resetMasker();
    }
    // One window all along: nothing said.
    w = world();
    ({ recorder } = await recorderIn());
    await recorder.watch(await w.open(), w.info, "one", { busy: () => false });
    saveByHand(w);
    expect((await recorder.stop()).text).not.toContain("Not recorded");
  });

  test("while it records: no action of the agent, and no mark, is taken; a look is", async () => {
    const w = world();
    const { recorder } = await recorderIn();
    const d = await w.open();
    await recorder.watch(d, w.info, "marks", { busy: () => false });
    const acts = w.asked.filter((op) => op === "act").length;
    expect((await failed(recorder.act(d, { do: "key", key: 0 }, "navigate", () => d.act({ do: "key", key: 0 })))).message).toContain("recording a person in this session");
    // Refused before any host is sent it: another process's host would not know of this recording.
    expect(w.asked.filter((op) => op === "act").length).toBe(acts);
    await expect(recorder.assert(d, { check: "title" })).rejects.toThrow("read at stop");
    // Stop may propose none: what then is said too (review of 0.9.0).
    await expect(recorder.assert(d, { check: "title" })).rejects.toThrow(`if it proposes none, add checks by editing "expect" in the file, or with {"op":"code","tidy":true}`);
    await expect(recorder.note("x")).rejects.toThrow("read at stop");
    await expect(recorder.undo()).rejects.toThrow("read at stop");
    expect(await d.look({ compact: true })).toContain("SAP Easy Access");
    expect(recorder.current?.steps).toHaveLength(0);
  });

  test("SAP GUI refuses to record: no recording is on, and no empty file is left", async () => {
    const w = world();
    const { dir, recorder } = await recorderIn();
    const d = await w.open();
    // The person's own script recording runs in that session.
    await d.watchPerson?.(() => false, () => {});
    expect((await failed(recorder.watch(d, w.info, "twice", { busy: () => false }))).message).toContain("already records a script");
    expect(recorder.recording).toBe(false);
    expect(readdirSync(dir)).toEqual([]);
    // The host opened for the refused start is closed; the first recording's is not.
    expect(w.recClosed()).toBe(1);
  });

  test("the server ends: what was recorded is saved, marked incomplete, and the script is gone", async () => {
    const w = world();
    const { recorder } = await recorderIn();
    await recorder.watch(await w.open(), w.info, "ended", { busy: () => false });
    saveByHand(w);
    await recorder.close();
    expect(w.disk.size).toBe(0);
    const t = await recorder.load("ended");
    expect(t.recorded.incomplete).toBe(true);
    expect(t.steps).toHaveLength(4);
  });

  test("through sap_record watch and stop", async () => {
    const w = world();
    const dir = await tmp("saprec-sapgui-tool-");
    const { server } = createServer({ policy: off, surfaces: [w.surface], record: { dir, auto: false, by: "test", pollMs: 5 }, recordTools: true });
    const client = new Client({ name: "t", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const call = async (args: Record<string, unknown>) => (await client.callTool({ name: "sap_record", arguments: args })) as { isError?: boolean; content: { text: string }[] };
    const start = await call({ op: "watch", name: "tool" });
    expect(start.content[0]?.text).toContain("Recording a person");
    const act = (await client.callTool({ name: "sap_act", arguments: { action: { do: "key", key: 0 } } })) as { isError?: boolean; content: { text: string }[] };
    expect(act.isError).toBe(true);
    expect(act.content[0]?.text).toContain("recording a person");
    saveByHand(w);
    const stop = await call({ op: "stop" });
    expect(stop.content[0]?.text).toContain('Recorded "tool" (4 steps)');
    await client.close();
  });
});

describe("host-lib.ps1: the recorder", () => {
  const lib = readFileSync(join(import.meta.dir, "../../../src/surfaces/sapgui/ps/host-lib.ps1"), "utf8");
  const fn = (name: string) => {
    const at = lib.indexOf(`function ${name}`);
    expect(at).toBeGreaterThan(0);
    return lib.slice(at, lib.indexOf("\n}\n", at));
  };
  test("the script is deleted in a finally, at the host's end, and a dead host's at the next start", () => {
    expect(fn("Rec-End")).toMatch(/finally \{[^}]*Rec-Delete/);
    expect(fn("Op-RecordStart")).toMatch(/catch \{\s*\[void\]\(Rec-End/);
    const loop = lib.slice(lib.indexOf("function Start-Host"));
    expect(loop.indexOf("Rec-Sweep")).toBeGreaterThan(0);
    expect(loop.indexOf("Rec-Sweep")).toBeLessThan(loop.indexOf("ReadLine"));
    expect(loop.slice(loop.indexOf("$writer.WriteLine"))).toContain("Rec-End");
  });
  test("an action is refused before anything is sent while the session is recorded", () => {
    const act = fn("Op-Act");
    expect(act.indexOf("RECORDING:")).toBeGreaterThan(0);
    expect(act.indexOf("RECORDING:")).toBeLessThan(act.indexOf("'SendVKey'"));
    // The same words as the server's own refusal (surfaces/sapgui/connection.ts), which comes first.
    expect(act).toContain(`'RECORDING: ${RECORDING_REFUSAL}'`);
  });
  test("also a recording another process started: by the session's own Record flag, which any host reads", () => {
    const act = fn("Op-Act");
    expect(act.indexOf("Rec-Refuse $ses")).toBeGreaterThan(act.indexOf("Get-Session"));
    expect(act.indexOf("Rec-Refuse $ses")).toBeLessThan(act.indexOf("'SendVKey'"));
    const refuse = fn("Rec-Refuse");
    // It only refuses: off, it returns; on, it throws, ours or not.
    expect(refuse).toMatch(/if \(-not \[bool\]\(T \$ses 'Record'\)\) \{ return \}/);
    expect(refuse.match(/throw 'RECORDING: Not sent:/g)).toHaveLength(2);
    // A script under this server's name: the CLI's record start --person, stopped with record stop.
    expect(fn("Rec-Ours")).toContain("-match $REC_NAME");
    expect(refuse).toMatch(/if \(Rec-Ours \$ses\) \{ throw '[^']*sap-ui-automation record stop/);
    expect(fn("Op-RecordStart")).toMatch(/if \(Rec-Ours \$ses\) \{ throw '[^']*sap-ui-automation record stop/);
  });
});
