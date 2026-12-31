/**
 * The extension's Start/Stop recording button: the request from the extension and its reply, the
 * server's "recording" note, the managed policy recordingDisabled (in the extension, the relay and the
 * recorder), the server side that starts the same person recording as sap_record watch, and the side
 * panel's logic (extension/record.js). Every body and screen here is synthetic. The last block runs the
 * real extension in Chromium when SAP_TEST_CHROME names a Chromium binary.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { type BrowserContext, chromium, type Worker } from "playwright-core";
import { Client as McpClient } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { recordThrough } from "../../../../src/surfaces/browser/extension/index.js";
import { ExtensionRelay, type ExtensionTab, type PanelRecordRequest, type PanelRecordResult, type RecordingState } from "../../../../src/surfaces/browser/extension/relay.js";
import { policyFromEnv } from "../../../../src/guard/guard.js";
import type { Action, Driver, ObservedStep, Surface } from "../../../../src/core/types.js";
import { parseTest } from "../../../../src/view/format.js";
import { recorderOptionsFromEnv } from "../../../../src/record/recorder.js";
import { createServer } from "../../../../src/mcp/server.js";
import { PersonWatch, type Post } from "../../../../src/surfaces/webgui/observe.js";
import { CODE, FakeExtension, type Msg } from "../../../helpers/extension-fake.js";
import { FakeSap } from "../../../helpers/record-fakes.js";

const ext = resolve(import.meta.dir, "../../../../extension");
const record = (await import(resolve(ext, "record.js"))) as {
  RECORDING_OFF: string;
  SERVER_TOO_OLD: string;
  recordingOf(m: unknown): { state: string; name: string; steps: number; actor: string; tabId: number | null } | null;
  recordView(s: unknown, said?: string, proposed?: unknown): { hidden: boolean; on: boolean; title: string; detail: string; button: { label: string; action: string; disabled: boolean } | null; checks?: { n: number; text: string }[]; skip?: boolean };
  proposedOf(r: unknown): { name: string; checks: { n: number; text: string }[] } | null;
};

const WEBGUI: ExtensionTab = { tabId: 5, targetId: "T5", url: "https://sap.example/sap/bc/gui/sap/its/webgui", title: "SAP Easy Access" };

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanup.splice(0).reverse()) await c();
});

async function startRelay(): Promise<ExtensionRelay> {
  const relay = new ExtensionRelay({ code: CODE, port: 0 });
  await relay.start();
  cleanup.push(() => relay.close());
  return relay;
}

/** A relay whose Start and Stop are answered by `handler`, and a paired extension with one Web GUI tab. */
async function panelSetup(handler?: (req: PanelRecordRequest) => Promise<PanelRecordResult>) {
  const relay = await startRelay();
  const calls: PanelRecordRequest[] = [];
  if (handler)
    relay.onRecord(async (req) => {
      calls.push(req);
      return handler(req);
    });
  const fake = await FakeExtension.connect(relay, [WEBGUI]);
  let rid = 0;
  const ask = async (fields: Msg): Promise<Msg> => {
    const id = ++rid;
    fake.send({ type: "request", rid: id, ...fields });
    return fake.client.next((m) => m.type === "reply" && m.rid === id);
  };
  return { relay, fake, calls, ask };
}

const ON: PanelRecordResult = { state: "on", name: "VA03 by hand", steps: 0, message: "Recording." };

describe("the extension asks, the server answers", () => {
  test("the relay's hello says which requests it answers", async () => {
    const relay = await startRelay();
    const fake = await FakeExtension.connect(relay, [WEBGUI]);
    expect(fake.hello.requests).toEqual(["record", "record-fiori"]);
  });

  test("the extension asks only what the server's hello says it answers: an older server fails at once", async () => {
    const bg = readFileSync(resolve(ext, "background.js"), "utf8");
    const fn = (name: string) => {
      const start = bg.search(new RegExp(`^(async )?function ${name}\\(`, "m"));
      return bg.slice(start, bg.indexOf("\n}\n", start) + 2);
    };
    const sent: Msg[] = [];
    // Copies of the server on ports 1 and 2, each with the requests its hello listed; tab 5 is held by `owner`.
    const make = (requests: string[][], owner?: number) =>
      new Function(
        "SERVER_TOO_OLD",
        "sent",
        `const SERVER_REQUEST_MS = 90000; const serverPending = new Map(); let nextRid = 0; let recordingConn = null;
         const NO_AGENT = "No agent is connected.";
         const conns = new Map(${JSON.stringify(requests)}.map((requests, i) => [i + 1, { port: i + 1, requests }]));
         const owners = new Map(${owner ? `[[5, conns.get(${owner})]]` : "[]"});
         function sendTo(c, m) { sent.push({ to: c.port, ...m }); return true; }
         ${fn("serverFor")}
         ${fn("serverRequest")}
         return serverRequest;`,
      )(record.SERVER_TOO_OLD, sent) as (op: string, f: Msg) => Promise<unknown>;
    await expect(make([[]])("record", { action: "start", tabId: 5 })).rejects.toThrow(record.SERVER_TOO_OLD);
    expect(sent).toEqual([]);
    void make([["record"]])("record", { action: "start", tabId: 5 }).catch(() => {});
    expect(sent).toEqual([{ to: 1, action: "start", tabId: 5, type: "request", rid: 1, op: "record" }]);
    // Two copies: Start goes to the one that holds the tab; an older one that holds it is passed over.
    sent.length = 0;
    void make([["record"], ["record"]], 2)("record", { action: "start", tabId: 5 }).catch(() => {});
    void make([[], ["record"]], 1)("record", { action: "start", tabId: 5 }).catch(() => {});
    expect(sent.map((m) => m.to)).toEqual([2, 2]);
    // From the hello to the panel: kept with the connection, forgotten when it ends.
    expect(fn("tryPort")).toContain("requests = Array.isArray(m.requests)");
    expect(fn("tryPort")).toContain("finish({ ok: true, chan: c, requests, version });");
    expect(fn("adopt")).toContain("requests: r.requests || []");
    expect(fn("dropConnection")).toContain("if (conns.get(conn.port) === conn) conns.delete(conn.port);");
    expect(fn("teardown")).toContain("await dropConnection(conn);");
    expect(fn("dropForReconnect")).toContain("await dropConnection(c);");
    expect(fn("panelState")).toContain('serverRecords: [...conns.values()].some((c) => c.requests.includes("record")),');
    expect(fn("panelState")).toContain('serverRecordsFiori: [...conns.values()].some((c) => c.requests.includes("record-fiori")),');
  });

  test("start names the tab; the server records on its session and replies", async () => {
    const { fake, calls, ask } = await panelSetup(async () => ON);
    const reply = await ask({ op: "record", action: "start", tabId: 5, name: "  VA03 by hand  " });
    expect(reply).toEqual({ type: "reply", rid: 1, result: ON });
    // The relay had not heard of the tab: it asked the extension for its shared tabs.
    expect(fake.of("tabs").length).toBe(1);
    expect(calls).toEqual([{ action: "start", session: "chrome:T5", name: "VA03 by hand" }]);
  });

  test("stop needs no tab", async () => {
    const { calls, ask } = await panelSetup(async () => ({ ...ON, state: "off", steps: 4, message: "Saved 4 steps." }));
    expect((await ask({ op: "record", action: "stop" })).result).toMatchObject({ state: "off", steps: 4 });
    expect(calls).toEqual([{ action: "stop" }]);
  });

  test("accept names the recording and the checks; anything else is refused before the server sees it", async () => {
    const { calls, ask } = await panelSetup(async () => ({ state: "off", name: "by hand", steps: 7, message: "2 checks added." }));
    expect((await ask({ op: "record", action: "accept", name: "by hand", accept: [1, 3] })).result).toMatchObject({ message: "2 checks added." });
    expect((await ask({ op: "record", action: "accept", name: "by hand", accept: "all" })).result).toMatchObject({ state: "off" });
    expect((await ask({ op: "record", action: "accept", accept: "all" })).error.message).toContain("names the recording");
    expect((await ask({ op: "record", action: "accept", name: "by hand", accept: [0] })).error.message).toContain('"all" or the numbers');
    expect((await ask({ op: "record", action: "accept", name: "by hand", accept: "1; rm" })).error.message).toContain('"all" or the numbers');
    expect(calls).toEqual([
      { action: "accept", name: "by hand", accept: [1, 3] },
      { action: "accept", name: "by hand", accept: "all" },
    ]);
  });

  test("what the server cannot do comes back as an error that says what to do", async () => {
    const { ask } = await panelSetup(async () => {
      throw new Error("Not yet: recording works in Web GUI and Fiori tabs only. This tab is Web Dynpro.");
    });
    expect((await ask({ op: "record", action: "start", tabId: 5 })).error.message).toContain("Not yet");
    expect((await ask({ op: "record", action: "start", tabId: 9 })).error.message).toContain("not shared with the agent");
    expect((await ask({ op: "record", action: "pause", tabId: 5 })).error.message).toContain('"start", "stop" or "accept"');
    expect((await ask({ op: "record", action: "start" })).error.message).toContain("names its tab");
    expect((await ask({ op: "logon", system: "ECC" })).error.message).toContain('Unknown request "logon"');
  });

  test("a server that cannot record from the panel says so", async () => {
    const { ask } = await panelSetup();
    expect((await ask({ op: "record", action: "start", tabId: 5 })).error.message).toContain("record start --person");
  });

  test("a request without a usable rid gets no reply", async () => {
    const { fake } = await panelSetup(async () => ON);
    for (const rid of [undefined, 1.5, "", "x".repeat(65), {}]) fake.send({ type: "request", rid, op: "record", action: "stop" });
    fake.send({ type: "request", rid: "last", op: "record", action: "stop" });
    const reply = await fake.client.next((m) => m.type === "reply");
    expect(reply.rid).toBe("last");
  });
});

describe("the recording note", () => {
  test("says the state, the step count and the tab; again to an extension that connects later", async () => {
    const { relay, fake, ask } = await panelSetup(async () => ON);
    await ask({ op: "record", action: "start", tabId: 5 });
    relay.recording({ state: "on", name: "VA03 by hand", steps: 2, actor: "person", session: "chrome:T5" });
    expect(await fake.client.next((m) => m.type === "recording")).toEqual({ type: "recording", state: "on", name: "VA03 by hand", steps: 2, actor: "person", tabId: 5 });
    fake.client.close();
    await fake.client.closed;
    const again = await FakeExtension.connect(relay, [WEBGUI]);
    expect(await again.client.next((m) => m.type === "recording")).toMatchObject({ state: "on", steps: 2, tabId: 5 });
    relay.recording({ state: "off", name: "VA03 by hand", steps: 3, actor: "person", session: "chrome:T5" });
    expect(await again.client.next((m) => m.type === "recording")).toMatchObject({ state: "off", steps: 3, tabId: 5 });
  });

  test("a session that is not a tab has no tabId", async () => {
    const relay = await startRelay();
    const fake = await FakeExtension.connect(relay);
    relay.recording({ state: "on", name: "x", steps: 0, actor: "agent", session: "sapgui:ses[0]" });
    expect((await fake.client.next((m) => m.type === "recording")).tabId).toBeUndefined();
  });
});

describe("recordingDisabled", () => {
  test("the relay refuses Start, and stops a person recording that runs when the policy arrives", async () => {
    const { relay, fake, calls, ask } = await panelSetup(async (req) => (req.action === "stop" ? { ...ON, state: "off" } : ON));
    relay.recording({ state: "on", name: "by hand", steps: 1, actor: "person", session: "chrome:T5" });
    fake.send({ type: "settings", recordingDisabled: true });
    expect((await ask({ op: "record", action: "start", tabId: 5 })).error.message).toContain("turned recording off");
    expect(relay.recordingRefused).toContain("recordingDisabled");
    expect(calls).toEqual([{ action: "stop" }]);
    fake.send({ type: "settings", recordingDisabled: false });
    await ask({ op: "record", action: "start", tabId: 5 });
    expect(relay.recordingRefused).toBeUndefined();
  });

  test("stays when the extension goes, until the next one sends its own settings", async () => {
    const { relay, fake } = await panelSetup(async () => ON);
    fake.send({ type: "settings", recordingDisabled: true });
    const deadline = Date.now() + 2000;
    while (!relay.recordingRefused && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));
    expect(relay.recordingRefused).toContain("recordingDisabled");
    fake.client.close();
    await fake.client.closed;
    while (relay.extensionInfo().connected && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));
    // A worker that restarts pairs before it says its policy: person recordings stay refused meanwhile.
    expect(relay.recordingRefused).toContain("recordingDisabled");
    const again = await FakeExtension.connect(relay, [WEBGUI]);
    expect(relay.recordingRefused).toContain("recordingDisabled");
    again.send({ type: "settings", recordingDisabled: false });
    while (relay.recordingRefused && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));
    expect(relay.recordingRefused).toBeUndefined();
  });

  test("an agent recording is not stopped by it", async () => {
    const { relay, fake, calls, ask } = await panelSetup(async () => ON);
    relay.recording({ state: "on", name: "agent", steps: 1, actor: "agent", session: "chrome:T5" });
    fake.send({ type: "settings", recordingDisabled: true });
    await ask({ op: "record", action: "stop" });
    expect(calls).toEqual([{ action: "stop" }]);
  });

  test("in the schema, read from managed storage, and checked on Start before the panel asks the server", () => {
    const schema = JSON.parse(readFileSync(resolve(ext, "managed_schema.json"), "utf8"));
    expect(schema.properties.recordingDisabled.type).toBe("boolean");
    const bg = readFileSync(resolve(ext, "background.js"), "utf8");
    expect(bg).toContain("recordingDisabled: managed.recordingDisabled === true,");
    const handler = bg.slice(bg.indexOf('case "record": {'), bg.indexOf("case \"clearActivity\":"));
    expect(handler.indexOf("throw new Error(RECORDING_OFF)")).toBeGreaterThan(0);
    expect(handler.indexOf("throw new Error(RECORDING_OFF)")).toBeLessThan(handler.indexOf("serverRequest("));
    // Start only: Stop always reaches the server.
    expect(handler).toContain('if (action === "start" && (await getConfig()).recordingDisabled) throw new Error(RECORDING_OFF);');
    expect(handler.indexOf('const action = msg.action === "stop"')).toBeLessThan(handler.indexOf("RECORDING_OFF"));
    // The server hears of it on every connection and when the policy changes.
    expect(bg).toContain('const msg = { type: "settings", recordingDisabled: cfg.recordingDisabled };');
    expect(bg).toContain("await sendSettings(conn).catch(() => {});");
    expect(bg).toMatch(/area === "managed" && "recordingDisabled" in changes\) sendSettings\(\)/);
  });
  test("every text the user, the admin and the store read says who starts a recording: the person or the agent", () => {
    const read = (p: string) => readFileSync(resolve(ext, "..", p), "utf8").replace(/\s+/g, " ");
    const schema = JSON.parse(readFileSync(resolve(ext, "managed_schema.json"), "utf8")).properties.recordingDisabled.description as string;
    expect(schema).not.toContain("only after pressing Start");
    expect(schema).toContain("a recording starts when the user presses Start recording or when the user's local agent starts one (sap_record watch)");
    expect(schema).toContain("whether the user or an agent starts it");
    const readme = read("extension/README.md");
    expect(readme).not.toContain("Only after you press **Start recording**");
    expect(readme).toContain("A recording starts when you press **Start recording** in the side panel, or when your agent starts one (`sap_record watch`)");
    expect(readme).toContain("**Stop recording** ends it at any time");
    for (const doc of ["extension/PRIVACY.md", "extension/STORE.md", "extension/REVIEW.md", "docs/guides/record-a-person.md", "docs/guides/chrome.md"]) {
      const text = read(doc);
      expect(text, doc).toMatch(/agent (can (also )?)?starts? (one|a (person )?recording)|let your agent start it/);
      expect(text, doc).toContain("REC");
    }
  });
});

// ---------------------------------------------------------------- the server side

/** A Web GUI session a "person" works in (as in record/person.test.ts), with the id of an extension tab. */
function personSurface(surface: "webgui" | "fiori" = "webgui") {
  const sap = new FakeSap(surface);
  sap.info.id = "chrome:T5";
  const base = sap.driver();
  const act = base.act.bind(base);
  let send: ((body: string) => void) | undefined;
  const driver: Driver = Object.assign(base, {
    async watchPerson(busy: () => boolean, on: (s: ObservedStep) => void | Promise<void>) {
      const w = new PersonWatch(
        {
          look: async () => sap.view(),
          settle: async () => {},
          requests: (cb) => {
            send = cb;
            return () => (send = undefined);
          },
          rate: (a: Action) => ({ risk: "navigate", reason: a.do }),
          now: () => new Date("2026-01-02T03:04:05Z"),
        },
        busy,
        on,
      );
      await w.start();
      return w;
    },
  });
  sap.driver = () => driver;
  const person = async (posts: Post[], ...effect: Action[]) => {
    for (const a of effect) await act(a);
    send?.(JSON.stringify(posts));
    await new Promise((r) => setTimeout(r, 10));
  };
  const s: Surface = { name: surface, discover: async () => [{ ...sap.info }], open: async () => driver, doctor: async () => [] };
  return { surface: s, person };
}

async function serverWith(surface: "webgui" | "fiori" = "webgui", recordTools = true) {
  const dir = await mkdtemp(join(tmpdir(), "sap-panel-record-"));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  const p = personSurface(surface);
  const created = createServer({ recordTools, policy: policyFromEnv({ SAP_WRITE: "off" }), surfaces: [p.surface], record: recorderOptionsFromEnv({ SAP_RECORD_DIR: dir }, "test"), pollMs: 5 });
  const client = new McpClient({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([created.server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown>) => (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
  const notes: RecordingState[] = [];
  created.recorder.onChange((n) => notes.push(n));
  return { ...created, ...p, dir, call, notes, client };
}

const enter: Post = { post: "vkey/0/ses[0]" };
const screen: Post = { get: "state/ur" };

describe("Start and Stop on the server", () => {
  test("Start records the person on the tab's session, as sap_record watch; Stop saves it and says where", async () => {
    const { panelRecord, person, dir, notes, recorder } = await serverWith();
    const on = await panelRecord({ action: "start", session: "chrome:T5", name: "VA03 by hand" });
    expect(on).toMatchObject({ state: "on", name: "VA03 by hand", steps: 0 });
    expect(recorder.watching).toBe(true);
    await person([{ content: "/nZA03", post: "okcode/ses[0]" }, enter, screen], { do: "okcode", value: "/nZA03" });
    const off = await panelRecord({ action: "stop" });
    expect(off).toMatchObject({ state: "off", name: "VA03 by hand", steps: 1 });
    expect(off.message).toContain(join(dir, "va03-by-hand.saptest.json"));
    const t = parseTest(await readFile(join(dir, "va03-by-hand.saptest.json"), "utf8"));
    expect(t.recorded.actor).toBe("person");
    expect(t.steps.map((s) => [s.action?.do, s.observed])).toEqual([["okcode", true]]);
    // The notes the side panel gets: on, a step, off.
    expect(notes.map((n) => [n.state, n.steps, n.actor, n.session])).toEqual([
      ["on", 0, "person", "chrome:T5"],
      ["on", 1, "person", "chrome:T5"],
      ["off", 1, "person", "chrome:T5"],
    ]);
  });

  test("Stop answers with the proposed checks; Add checks puts the ticked ones into the file (SAP-225)", async () => {
    const { panelRecord, person, dir } = await serverWith("webgui", false);
    await panelRecord({ action: "start", session: "chrome:T5", name: "by hand" });
    await person([{ content: "/nZA03", post: "okcode/ses[0]" }, enter, screen], { do: "okcode", value: "/nZA03" });
    await person([{ content: "5000", post: "value/wnd[0]/usr/ctxtZORD-VBELN" }, enter, screen], { do: "set", id: "ctxtZORD-VBELN", value: "5000" }, { do: "key", key: 0 });
    const off = await panelRecord({ action: "stop" });
    expect(off.proposed?.map((p) => p.text)).toEqual([
      'the window title is "Display Order 5000: Overview" after step 3',
      'the transaction is "ZA03" after step 3',
      'field "Order" (ZORD-VBELN) is "5000" after step 3',
      'field "Customer" (ZORD-KUNNR) is "2200" after step 3',
    ]);
    expect(off.message).toContain("Tick the checks");
    const added = await panelRecord({ action: "accept", name: "by hand", accept: [1, 4] });
    expect(added).toMatchObject({ state: "off", name: "by hand", steps: 3 });
    expect(added.message).toContain("2 checks added");
    const t = parseTest(await readFile(join(dir, "by-hand.saptest.json"), "utf8"));
    expect(t.steps[2]?.expect?.map((c) => c.check)).toEqual(["title", "field"]);
    expect(t.proposed).toHaveLength(2);
  });

  test("with the record tools off (the default), Start and Stop record and save as before", async () => {
    const { panelRecord, person, dir, client } = await serverWith("webgui", false);
    expect((await client.listTools()).tools.map((t) => t.name)).not.toContain("sap_record");
    expect(await panelRecord({ action: "start", session: "chrome:T5", name: "by hand" })).toMatchObject({ state: "on" });
    await person([{ content: "/nZA03", post: "okcode/ses[0]" }, enter, screen], { do: "okcode", value: "/nZA03" });
    expect(await panelRecord({ action: "stop" })).toMatchObject({ state: "off", steps: 1 });
    expect(parseTest(await readFile(join(dir, "by-hand.saptest.json"), "utf8")).steps.length).toBe(1);
  });

  test("Start without a name, twice in the same second: two recordings, no clash", async () => {
    const { panelRecord, dir } = await serverWith();
    const a = await panelRecord({ action: "start", session: "chrome:T5" });
    await panelRecord({ action: "stop" });
    const b = await panelRecord({ action: "start", session: "chrome:T5" });
    await panelRecord({ action: "stop" });
    expect(a.name).toMatch(/^person \d{8}T\d{6}$/);
    expect(b.name).not.toBe(a.name);
    expect(b.name.startsWith("person ")).toBe(true);
    const files = (await readdir(dir)).filter((f) => f.endsWith(".saptest.json"));
    expect(files.length).toBe(2);
  });

  test("a Fiori tab: Start records the person there and says how (SAP-234)", async () => {
    const { panelRecord, recorder } = await serverWith("fiori");
    const on = await panelRecord({ action: "start", session: "chrome:T5", name: "app by hand" });
    expect(on).toMatchObject({ state: "on", name: "app by hand" });
    expect(on.message).toContain("open the app from the launchpad, or start in it");
    expect(recorder.watching).toBe(true);
    expect(await panelRecord({ action: "stop" })).toMatchObject({ state: "off", name: "app by hand" });
  });

  test("Stop leaves the agent's own recording to the agent; with none on, says so", async () => {
    const { panelRecord, call, recorder } = await serverWith();
    await expect(panelRecord({ action: "stop" })).rejects.toThrow("No recording is on.");
    expect((await call("sap_record", { op: "start", name: "agent" })).isError).toBeFalsy();
    await expect(panelRecord({ action: "stop" })).rejects.toThrow("The agent stops its own recording");
    expect(recorder.recording).toBe(true);
    // Start while it runs: the recorder's own answer.
    await expect(panelRecord({ action: "start", session: "chrome:T5" })).rejects.toThrow("already on");
  });

  test("the panel and sap_record watch are refused alike under recordingDisabled; nothing is recorded", async () => {
    const { panelRecord, recorder, call, dir } = await serverWith();
    const relay = await startRelay();
    recordThrough(relay, panelRecord, recorder);
    const fake = await FakeExtension.connect(relay, [WEBGUI]);
    fake.send({ type: "settings", recordingDisabled: true });
    await new Promise((r) => setTimeout(r, 50));
    const watched = await call("sap_record", { op: "watch", name: "by hand" });
    expect(watched.isError).toBe(true);
    expect(watched.content[0]?.text).toContain("turned recording off");
    await expect(panelRecord({ action: "start", session: "chrome:T5" })).rejects.toThrow("turned recording off");
    expect(recorder.recording).toBe(false);
    expect(await readFile(join(dir, "by-hand.saptest.json"), "utf8").catch(() => "none")).toBe("none");
    // The agent's own recording (it records what the agent does) is not a person recording: not refused.
    expect((await call("sap_record", { op: "start", name: "agent" })).isError).toBeFalsy();
  });

  test("the policy that comes while sap_record watch starts: refused, nothing left running or saved", async () => {
    const { panelRecord, recorder, call, dir, person } = await serverWith();
    const relay = await startRelay();
    recordThrough(relay, panelRecord, recorder);
    await FakeExtension.connect(relay, [WEBGUI]);
    // The settings frame lands right after the first check, before the recording says "on".
    const check = recorder.refusePerson;
    let first = true;
    recorder.refusePerson = (info) => {
      const r = check?.(info);
      if (first) (relay as unknown as { onExtensionMessage(m: Msg): void }).onExtensionMessage({ type: "settings", recordingDisabled: true });
      first = false;
      return r;
    };
    const watched = await call("sap_record", { op: "watch", name: "by hand" });
    expect(watched.isError).toBe(true);
    expect(watched.content[0]?.text).toContain("turned recording off");
    expect(recorder.recording).toBe(false);
    expect(recorder.watching).toBe(false);
    expect(await readFile(join(dir, "by-hand.saptest.json"), "utf8").catch(() => "none")).toBe("none");
    await person([{ content: "/nZA03", post: "okcode/ses[0]" }, enter, screen], { do: "okcode", value: "/nZA03" });
    expect(recorder.recording).toBe(false);
  });

  test("the policy that comes while the watch starts: the recording ends, the watch too, and no file is left", async () => {
    const { panelRecord, recorder, call, dir } = await serverWith();
    let calls = 0;
    // Allowed at the first two checks, refused at the last (the watch has started by then).
    recorder.refusePerson = () => (++calls >= 3 ? "Your organization turned recording off in the SAP UI MCP extension (policy recordingDisabled). Nothing was recorded." : undefined);
    const watched = await call("sap_record", { op: "watch", name: "by hand" });
    expect(watched.isError).toBe(true);
    expect(watched.content[0]?.text).toContain("turned recording off");
    expect(calls).toBe(3);
    expect(recorder.recording).toBe(false);
    expect(recorder.watching).toBe(false);
    // The error says nothing was recorded: no file under that name, and the name can be used again.
    expect(watched.content[0]?.text).toContain("Nothing was recorded.");
    expect(await readdir(dir)).toEqual([]);
    await expect(panelRecord({ action: "stop" })).rejects.toThrow("No recording is on.");
  });

  test("the policy that comes while the watch starts, after a step was seen: saved, and the error says where", async () => {
    const { recorder, call, dir, surface } = await serverWith();
    const driver = await surface.open({} as never);
    const watchPerson = driver.watchPerson!.bind(driver);
    // A step the person did while the watch started.
    driver.watchPerson = async (busy, on) => {
      const w = await watchPerson(busy, on);
      await on({ action: { do: "okcode", value: "/nZA03" }, risk: "navigate", at: new Date("2026-01-02T03:04:05Z") });
      return w;
    };
    let calls = 0;
    recorder.refusePerson = () => (++calls >= 3 ? "Your organization turned recording off in the SAP UI MCP extension (policy recordingDisabled). Nothing was recorded." : undefined);
    const watched = await call("sap_record", { op: "watch", name: "by hand" });
    expect(watched.isError).toBe(true);
    const text = watched.content[0]?.text ?? "";
    expect(text).toContain("turned recording off");
    expect(text).not.toContain("Nothing was recorded");
    expect(text).toContain(`the 1 step seen before is saved to ${join(dir, "by-hand.saptest.json")}`);
    expect(parseTest(await readFile(join(dir, "by-hand.saptest.json"), "utf8")).steps.length).toBe(1);
    expect(recorder.recording).toBe(false);
  });

  test("the panel's notes reach the extension through the relay, with the tab", async () => {
    const { panelRecord, recorder, person } = await serverWith();
    const relay = await startRelay();
    recordThrough(relay, panelRecord, recorder);
    const fake = await FakeExtension.connect(relay, [WEBGUI]);
    fake.send({ type: "request", rid: 1, op: "record", action: "start", tabId: 5 });
    expect((await fake.client.next((m) => m.type === "reply")).result).toMatchObject({ state: "on", steps: 0 });
    expect(await fake.client.next((m) => m.type === "recording")).toMatchObject({ state: "on", steps: 0, actor: "person", tabId: 5 });
    await person([{ content: "/nZA03", post: "okcode/ses[0]" }, enter, screen], { do: "okcode", value: "/nZA03" });
    expect(await fake.client.next((m) => m.type === "recording")).toMatchObject({ state: "on", steps: 1, tabId: 5 });
    fake.send({ type: "request", rid: 2, op: "record", action: "stop" });
    expect((await fake.client.next((m) => m.type === "reply" && m.rid === 2)).result).toMatchObject({ state: "off", steps: 1 });
    expect(await fake.client.next((m) => m.type === "recording")).toMatchObject({ state: "off", steps: 1 });
  });
});

// ---------------------------------------------------------------- the side panel

describe("the side panel", () => {
  const tab = { tabId: 5, shared: true, system: "s1", kind: "webgui" };
  const base = { status: "connected", currentTab: tab, recording: null, recordingDisabled: false, serverRecords: true };

  test("the server's note, checked", () => {
    expect(record.recordingOf({ type: "recording", state: "on", name: "x", steps: 3, actor: "person", tabId: 5 })).toEqual({ state: "on", name: "x", steps: 3, actor: "person", tabId: 5 });
    expect(record.recordingOf({ type: "recording", state: "off", name: "x", steps: 3 })).toBeNull();
    expect(record.recordingOf({ type: "recording", state: "on", steps: -1, actor: "robot", tabId: "5", name: 7 })).toEqual({ state: "on", name: "", steps: 0, actor: "person", tabId: null });
    expect(record.recordingOf({ type: "activity", state: "on" })).toBeNull();
  });

  test("a Web GUI tab with an agent connected: Start", () => {
    const v = record.recordView(base);
    expect(v).toMatchObject({ hidden: false, on: false, title: "Record what you do", button: { label: "Start recording", action: "start", disabled: false } });
    expect(v.detail).toContain("Passwords are never recorded");
  });

  test("not here: a tab that is not a shared system shows nothing", () => {
    expect(record.recordView({ ...base, currentTab: null }).hidden).toBe(true);
    expect(record.recordView({ ...base, currentTab: { ...tab, shared: false } }).hidden).toBe(true);
    expect(record.recordView({ ...base, currentTab: { ...tab, system: null } }).hidden).toBe(true);
  });

  test("Fiori: Start where the server records there, else update it; no agent, or the policy: no Start, and the panel says why", () => {
    const fiori = { ...tab, kind: "fiori" };
    expect(record.recordView({ ...base, currentTab: fiori, serverRecordsFiori: true })).toMatchObject({ detail: "Work through an app by hand. It becomes a test you can replay. Passwords are never recorded.", button: { action: "start", disabled: false } });
    expect(record.recordView({ ...base, currentTab: fiori })).toMatchObject({ detail: record.SERVER_TOO_OLD, button: { disabled: true } });
    expect(record.recordView({ ...base, status: "disconnected" })).toMatchObject({ detail: "Start your agent app first: it saves the recording.", button: { disabled: true } });
    expect(record.recordView({ ...base, recordingDisabled: true })).toMatchObject({ detail: record.RECORDING_OFF, button: null });
  });

  test("while it records: the step count and Stop, here or from another tab", () => {
    const recording = { state: "on", name: "VA03 by hand", steps: 1, actor: "person", tabId: 5 };
    const v = record.recordView({ ...base, recording });
    expect(v).toMatchObject({ on: true, title: "Recording: 1 step", button: { label: "Stop recording", action: "stop" } });
    expect(v.detail).toContain("this tab");
    const elsewhere = record.recordView({ ...base, recording: { ...recording, steps: 4 }, currentTab: { ...tab, tabId: 9 } });
    expect(elsewhere).toMatchObject({ title: "Recording: 4 steps", button: { action: "stop" } });
    expect(elsewhere.detail).toContain("another tab");
    // Shown on any tab, also one that is not SAP.
    expect(record.recordView({ ...base, recording, currentTab: null }).hidden).toBe(false);
    // Under the policy too: a recording still on can be stopped.
    expect(record.recordView({ ...base, recording, recordingDisabled: true })).toMatchObject({ on: true, button: { action: "stop", disabled: false } });
  });

  test("after Stop: the proposed checks, each with a box, and one button that adds the ones ticked (SAP-225)", () => {
    const proposed = record.proposedOf({ name: "by hand", proposed: [{ n: 1, text: "the status bar contains \"saved\"" }, { n: 2, text: "x".repeat(400) }, { n: "3", text: 4 }] });
    expect(proposed?.checks.map((c) => c.n)).toEqual([1, 2]);
    expect(proposed?.checks[1]?.text.length).toBeLessThanOrEqual(300);
    expect(record.proposedOf({ name: "by hand", proposed: [] })).toBeNull();
    expect(record.proposedOf({ name: "", proposed: [{ n: 1, text: "a" }] })).toBeNull();
    const v = record.recordView(base, "Saved 7 steps.", proposed);
    expect(v).toMatchObject({ hidden: false, on: false, title: "Recording saved", button: { label: "Add checks", action: "accept", disabled: false }, skip: true });
    expect(v.detail).toContain("Saved 7 steps.");
    expect(v.checks).toHaveLength(2);
    // On any tab, as the answer it follows.
    expect(record.recordView({ ...base, currentTab: null }, "Saved.", proposed).checks).toHaveLength(2);
    // A recording started since (the agent's, perhaps) comes first.
    expect(record.recordView({ ...base, recording: { state: "on", name: "a", steps: 0, actor: "person", tabId: 5 } }, "", proposed).button?.action).toBe("stop");
  });

  test("the agent's own recording: shown, Stop left to the agent", () => {
    expect(record.recordView({ ...base, recording: { state: "on", name: "a", steps: 2, actor: "agent", tabId: 5 } })).toMatchObject({ on: true, title: "The agent is recording", button: null });
  });

  test("a server too old to record from the panel: no Start, and the panel says to update it", () => {
    for (const serverRecords of [false, undefined]) {
      const v = record.recordView({ ...base, serverRecords });
      expect(v).toMatchObject({ detail: record.SERVER_TOO_OLD, button: { action: "start", disabled: true } });
    }
    expect(record.SERVER_TOO_OLD).toContain("Update sap-ui-automation");
  });

  test("a recording the agent starts after a Stop shows itself, not the last Stop's answer", () => {
    const said = "Saved 3 steps to /x/a.saptest.json.";
    const v = record.recordView({ ...base, recording: { state: "on", name: "VA03 by hand", steps: 0, actor: "person", tabId: 5 } }, said);
    expect(v).toMatchObject({ on: true, title: "Recording: 0 steps", button: { action: "stop" } });
    expect(v.detail).toBe("VA03 by hand. Work in this tab as usual. Each step is saved as you go.");
  });

  test("after Stop, where it was saved", () => {
    expect(record.recordView(base, "Saved 3 steps to /x/a.saptest.json.").detail).toBe("Saved 3 steps to /x/a.saptest.json.");
    expect(record.recordView({ ...base, currentTab: null }, "Saved 3 steps.")).toMatchObject({ hidden: false, title: "Recording saved" });
  });

  test("the panel draws the view, the badge follows the note, and the version is 0.6.0", () => {
    const panel = readFileSync(resolve(ext, "panel.js"), "utf8");
    expect(panel).toContain("recordView(s, recordSaid, recordProposed, recordLibrary)");
    // Add checks sends the ticked boxes for the recording the Stop named.
    expect(panel).toContain('send({ cmd: "record", action, name: recordProposed.name, accept })');
    expect(panel).toContain('send({ cmd: "record", action, tabId: activeTabId, ...(name ? { name } : {}) })');
    const bg = readFileSync(resolve(ext, "background.js"), "utf8");
    expect(bg).toContain('if (m.type === "recording") return noteRecording(recordingOf(m), conn);');
    expect(bg).toMatch(/setBadgeText\(\{ text: on \? "REC" : "" \}\)/);
    // The server gone, its recording is gone: no badge left behind.
    const drop = bg.slice(bg.indexOf("async function dropConnection("), bg.indexOf("\n}\n", bg.indexOf("async function dropConnection(")));
    expect(drop).toContain("setRecording(null);");
    expect(JSON.parse(readFileSync(resolve(ext, "manifest.json"), "utf8")).version).toBe("0.6.0");
  });
});

// The real extension in a real Chromium: the side panel's Start and Stop recording reach the server as a
// request and come back as a reply, the server's "recording" note puts REC on the toolbar icon, and the
// managed policy recordingDisabled is refused in the extension and told to the server.
//
// Chrome reads managed storage from the OS's policy, which a test cannot write: the copy of the
// extension returns a stand-in policy from getManaged(), which the test can change in the worker.
//
// Runs when SAP_TEST_CHROME names a Chromium binary.
const exe = process.env.SAP_TEST_CHROME;
const APP = `<!doctype html><html><head><title>SAP Easy Access</title></head><body><input id="ToolbarOkCode"></body></html>`;

declare const chrome: { action: { getBadgeText(d: Record<string, unknown>): Promise<string> } };
declare const bridge: { command(m: Record<string, unknown>): Promise<Record<string, any>>; reconnect(): Promise<boolean> };

describe.skipIf(!exe)("Start and Stop recording in Chromium", () => {
  let dir: string;
  let site: Server;
  let origin: string;
  let relay: ExtensionRelay;
  let context: BrowserContext;
  let worker: Worker;
  const fromExtension: Record<string, any>[] = [];
  const asked: PanelRecordRequest[] = [];

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "sap-ext-record-"));
    site = createHttpServer((_req, res) => res.writeHead(200, { "content-type": "text/html" }).end(APP)).listen(0, "127.0.0.1");
    await new Promise((r) => site.once("listening", r));
    origin = `http://127.0.0.1:${(site.address() as { port: number }).port}`;

    relay = new ExtensionRelay({ code: CODE, port: 0 });
    await relay.start();
    relay.onRecord(async (req) => {
      asked.push(req);
      return req.action === "start"
        ? { state: "on", name: req.name ?? "by hand", steps: 0, message: "Recording." }
        : { state: "off", name: "by hand", steps: 2, message: "Saved 2 steps to /tmp/by-hand.saptest.json.", library: pathToFileURL(join(dir, "library.html")).href };
    });
    const r = relay as unknown as { onExtensionMessage(m: Record<string, any>): void };
    const onExt = r.onExtensionMessage.bind(relay);
    r.onExtensionMessage = (m) => {
      fromExtension.push(m);
      onExt(m);
    };

    const ext = join(dir, "ext");
    cpSync(resolve(import.meta.dir, "../../../../extension"), ext, { recursive: true });
    const bg = readFileSync(join(ext, "background.js"), "utf8");
    const read = "return (await chrome.storage.managed.get(null)) || {};";
    if (!bg.includes(read)) throw new Error("getManaged() changed: update this test's stand-in policy");
    const policy = { pairingCode: CODE, port: relay.port, allowedOrigins: ["http://127.0.0.1/*"] };
    writeFileSync(join(ext, "background.js"), bg.replace(read, `return { ...${JSON.stringify(policy)}, ...(globalThis.testPolicy || {}) };`));

    context = await chromium.launchPersistentContext(join(dir, "profile"), {
      executablePath: exe ?? "",
      headless: true,
      args: ["--headless=new", `--load-extension=${ext}`, `--disable-extensions-except=${ext}`],
      ignoreDefaultArgs: ["--disable-extensions"],
    });
    worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
    expect(await relay.waitForExtension(20_000)).toBe(true);
  }, 60_000);

  afterAll(async () => {
    await context?.close().catch(() => {});
    await relay?.close().catch(() => {});
    if (site) await new Promise((r) => site.close(r));
    if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  });

  /** The id of the shared tab at the app, from the extension's own tabs. */
  async function appTab(): Promise<number> {
    const page = await context.newPage();
    await page.goto(`${origin}/sap/bc/gui/sap/its/webgui/app`);
    const request = (relay as unknown as { request(t: string): Promise<{ tabs: { tabId: number; url: string }[] }> }).request.bind(relay);
    for (let i = 0; i < 100; i++) {
      const tab = (await request("tabs")).tabs.find((t) => t.url.startsWith(`${origin}/sap/bc/gui`));
      if (tab) return tab.tabId;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`the tab was never shared: ${JSON.stringify(fromExtension.slice(-5))}`);
  }

  const badge = () => worker.evaluate(() => chrome.action.getBadgeText({}));
  async function waitBadge(text: string): Promise<string> {
    for (let i = 0; i < 50 && (await badge()) !== text; i++) await new Promise((r) => setTimeout(r, 100));
    return badge();
  }

  test("Start sends the tab to the server, which records on its session; the note puts REC on the icon; Stop takes it off", async () => {
    const tabId = await appTab();
    const started = await worker.evaluate((id) => bridge.command({ cmd: "record", action: "start", tabId: id }), tabId);
    expect(started).toEqual({ ok: true, state: "on", message: "Recording." });
    expect(asked[0]).toMatchObject({ action: "start" });
    expect((asked[0] as { session: string }).session).toMatch(/^chrome:[0-9A-F]+$/);

    relay.recording({ state: "on", name: "by hand", steps: 1, actor: "person", session: (asked[0] as { session: string }).session });
    expect(await waitBadge("REC")).toBe("REC");

    const stopped = await worker.evaluate(() => bridge.command({ cmd: "record", action: "stop" }));
    expect(stopped).toMatchObject({ ok: true, state: "off", message: "Saved 2 steps to /tmp/by-hand.saptest.json.", library: true });
    relay.recording({ state: "off", name: "by hand", steps: 2, actor: "person" });
    expect(await waitBadge("")).toBe("");
  }, 40_000);

  test("the name typed in the panel goes to the server; after Stop, the library page opens in a tab", async () => {
    const tabId = await appTab();
    await worker.evaluate((id) => bridge.command({ cmd: "record", action: "start", tabId: id, name: "  VA03 by hand  " }), tabId);
    expect(asked.at(-1)).toMatchObject({ action: "start", name: "VA03 by hand" });
    writeFileSync(join(dir, "library.html"), "<!doctype html><title>Library</title>");
    await worker.evaluate(() => bridge.command({ cmd: "record", action: "stop" }));
    const opened = context.waitForEvent("page", { timeout: 10_000 });
    expect(await worker.evaluate(() => bridge.command({ cmd: "openLibrary" }))).toEqual({ ok: true });
    const page = await opened;
    expect(page.url()).toBe(pathToFileURL(join(dir, "library.html")).href);
    await page.close();
  }, 40_000);

  test("a tab that is not shared is refused before the server is asked", async () => {
    const before = asked.length;
    await expect(worker.evaluate(() => bridge.command({ cmd: "record", action: "start", tabId: 999999 }))).rejects.toThrow("not shared with the agent");
    expect(asked.length).toBe(before);
  });

  test("recordingDisabled: the extension refuses Start, not Stop, and tells the server", async () => {
    const tabId = await appTab();
    // The reconnect is awaited: connected again, the extension has sent its settings to the relay.
    const connected = await worker.evaluate(async () => {
      (globalThis as unknown as { testPolicy: unknown }).testPolicy = { recordingDisabled: true };
      return bridge.reconnect();
    });
    expect(connected).toBe(true);
    for (let i = 0; i < 100 && !relay.recordingRefused; i++) await new Promise((r) => setTimeout(r, 100));
    expect(relay.recordingRefused).toContain("recordingDisabled");
    const before = asked.length;
    await expect(worker.evaluate((id) => bridge.command({ cmd: "record", action: "start", tabId: id }), tabId)).rejects.toThrow("Your organization turned recording off.");
    expect(asked.length).toBe(before);
    const state = await worker.evaluate((id) => bridge.command({ cmd: "state", tabId: id }), tabId);
    expect(state.recordingDisabled).toBe(true);
    // Stop is never refused: a recording still on can always be ended.
    const stopped = await worker.evaluate(() => bridge.command({ cmd: "record", action: "stop" }));
    expect(stopped).toMatchObject({ ok: true, state: "off" });
    expect(asked.at(-1)).toEqual({ action: "stop" });
  }, 40_000);
});
