/**
 * The shared DIAG router over loopback (src/surfaces/diag/shared.ts): a
 * router host on its local socket, readers (DIAG surfaces) attached to it,
 * a fake SAP and a fake SAP GUI routed through it. One process; the test
 * with two processes is router-process.test.ts.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { diagRouterCommand } from "../../../src/cli/diag-router.js";
import type { Transport } from "../../../src/surfaces/sapgui/facts.js";
import { type DiagSurface, sapguiDiagSurface } from "../../../src/surfaces/diag/index.js";
import { buildRoute, niFrame } from "../../../src/surfaces/diag/router.js";
import { askRouter, clientName, type RouterAddress, routerAddress, type RouterHost, routerIdleMs, routerMode, type SpawnRouter, startRouterHost, statusLines } from "../../../src/surfaces/diag/shared.js";
import { END, message, screenHead } from "./decoder/build.js";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (ok: () => boolean | Promise<boolean>, ms = 3000) => {
  for (const end = Date.now() + ms; !(await ok()); ) {
    if (Date.now() > end) throw new Error("timed out");
    await sleep(10);
  }
};

const screenMsg = (title: string) => message([...screenHead({ title }), END], { info: 1 });
const noInput: Transport = { request: async () => ({}) as never, close() {} };
let nextPort = 41000 + Math.floor(Math.random() * 2000);

interface Lab {
  env: Record<string, string>;
  address: RouterAddress;
  host: RouterHost;
  /** Starts another host for the same address (what a reader's spawn would do). */
  spawn: SpawnRouter;
  hosts: RouterHost[];
}

/** A state directory, a router host listening on a free port, and a spawn that starts a new host in this process. */
async function lab(o: { idleMs?: number; historyLimit?: number; env?: Record<string, string>; port?: number } = {}): Promise<Lab> {
  const dir = mkdtempSync(join(tmpdir(), "sapdiag-shared-"));
  // The port names the router's files; the SAProuter itself listens on a port the system gives.
  const env = { SAP_CLI_STATE_DIR: dir, SAP_DIAG_PORT: String(nextPort++), ...o.env };
  const address = routerAddress(env, Number(env.SAP_DIAG_PORT));
  const hosts: RouterHost[] = [];
  const start = () => startRouterHost({ address, env, idleMs: o.idleMs ?? 0, port: o.port ?? 0, startedBy: "the test", ...(o.historyLimit ? { historyLimit: o.historyLimit } : {}) }).then((h) => (hosts.push(h), h));
  const host = await start();
  cleanups.push(async () => {
    for (const h of hosts) await h.close("test over");
    rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  });
  return { env, address, host, hosts, spawn: () => void start() };
}

function reader(l: Lab, name: string): DiagSurface {
  const s = sapguiDiagSurface(l.env, {
    transport: noInput,
    router: "shared",
    client: name,
    log: () => {},
    // A reader starts a router only when none answers: here one does.
    spawn: l.spawn,
    startTimeoutMs: 3000,
  });
  cleanups.push(() => s.close?.());
  return s;
}

/**
 * A reader whose link to the router is attached: what SAP sends from now on reaches it. A reader made
 * with reader() attaches in the background, and may come after a logon's history was trimmed (SAP-122).
 */
async function attachedReader(l: Lab, name: string): Promise<DiagSurface> {
  const s = reader(l, name);
  await s.link?.connect();
  expect(s.link?.state).toBe("attached");
  return s;
}

async function fakeSap(): Promise<{ port: number; socks: Socket[]; got: Buffer[] }> {
  const socks: Socket[] = [];
  const got: Buffer[] = [];
  const srv: Server = createServer((c) => {
    socks.push(c);
    c.on("data", (d: Buffer) => got.push(d));
    c.on("error", () => {});
  });
  cleanups.push(() => {
    for (const s of socks) s.destroy();
    srv.close();
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
  return { port: (srv.address() as { port: number }).port, socks, got };
}

/** SAP GUI logging on through the router to the fake SAP, which answers with a first screen. */
async function logon(host: RouterHost, sap: Awaited<ReturnType<typeof fakeSap>>, title: string): Promise<{ gui: Socket; sapSide: Socket; closed: Promise<void> }> {
  const before = sap.socks.length;
  const gui = await new Promise<Socket>((r) => {
    const s = connect({ host: "127.0.0.1", port: host.hub.port }, () => r(s));
  });
  gui.on("data", () => {});
  gui.on("error", () => {});
  cleanups.push(() => gui.destroy());
  const closed = new Promise<void>((r) => gui.once("close", () => r()));
  gui.write(niFrame(buildRoute({ version: 2, niVersion: 0x28, talkMode: 0, hops: [{ host: "127.0.0.1", service: "0", password: "" }, { host: "127.0.0.1", service: String(sap.port), password: "" }], next: 1 })));
  await until(() => sap.socks.length > before);
  const sapSide = sap.socks[sap.socks.length - 1] as Socket;
  sapSide.write(screenMsg(title));
  return { gui, sapSide, closed };
}

const titles = async (s: DiagSurface) => (await s.discover()).map((x) => x.title);

describe("two readers of one routed logon", () => {
  test("both read it; closing one keeps the logon and the other reader's view of it", async () => {
    const l = await lab();
    const sap = await fakeSap();
    const a = await attachedReader(l, "reader A");
    expect(await titles(a)).toEqual([]);
    const { gui, sapSide, closed } = await logon(l.host, sap, "Synthetic One");
    await until(async () => (await titles(a)).includes("Synthetic One"));
    // The second reader comes later, and reads the logon from its start.
    const b = reader(l, "reader B");
    expect(await titles(b)).toEqual(["Synthetic One"]);
    const [info] = await b.discover();
    expect(info?.id).toMatch(/^sapgui:diag:\d+:0$/);
    expect(info?.where).toContain("through the DIAG router");
    // A goes away: the logon stays.
    await a.close?.();
    await until(() => l.host.status().clients.length === 1);
    let ended = false;
    void closed.then(() => (ended = true));
    sapSide.write(screenMsg("Synthetic Two"));
    await until(async () => (await titles(b)).includes("Synthetic Two"));
    gui.write("still here");
    await until(() => Buffer.concat(sap.got).toString().includes("still here"));
    expect(ended).toBe(false);
    expect(l.host.status().connections.length).toBe(1);
    // A reader that comes back reads it again.
    const again = reader(l, "reader A again");
    expect(await titles(again)).toEqual(["Synthetic Two"]);
  });

  test("a link that breaks while the router runs attaches again and goes on where it was", async () => {
    const l = await lab();
    const sap = await fakeSap();
    const b = reader(l, "reader B");
    const { sapSide } = await logon(l.host, sap, "Synthetic One");
    await until(async () => (await titles(b)).includes("Synthetic One"));
    const [before] = await b.discover();
    // Broken from the router's side (a reader that fell behind is dropped this way).
    const sockets = (l.host.hub as unknown as { followers: Set<unknown> }).followers.size;
    expect(sockets).toBe(1);
    (b.link as unknown as { socket: Socket }).socket.destroy();
    await until(() => b.link?.state === "attached" && l.host.status().clients.length === 1);
    sapSide.write(screenMsg("Synthetic Two"));
    await until(async () => (await titles(b)).includes("Synthetic Two"));
    // The same session: the link went on, it did not read the logon again as a new one.
    const after = await b.discover();
    expect(after.length).toBe(1);
    expect(after[0]?.id).toBe(before?.id);
  });
});

describe("the status", () => {
  test("names the owner, the readers, the transport, the decoding and the idle policy", async () => {
    const l = await lab({ idleMs: 30 * 60_000 });
    const sap = await fakeSap();
    const a = reader(l, "reader A");
    await logon(l.host, sap, "Synthetic One");
    await until(async () => (await titles(a)).includes("Synthetic One"));
    const r = await askRouter(l.address, { op: "status" });
    if (!r?.ok || !("status" in r)) throw new Error("no status");
    const s = r.status;
    expect(s.pid).toBe(process.pid);
    expect(s.startedBy).toBe("the test");
    expect(s.listening).toBe(true);
    expect(s.clients.map((c) => c.name)).toEqual(["reader A"]);
    expect(s.transport).toContain("SNC-encrypted connections are relayed but cannot be read (not supported)");
    expect(s.idle.minutes).toBe(30);
    expect(s.connections[0]).toMatchObject({ system: "XYZ", client: "100", user: "TESTER", sessions: 1, replayable: true });
    expect(s.connections[0]?.decoding).toMatchObject({ snc: false, lostBytes: 0 });
    const lines = statusLines(s).join("\n");
    expect(lines).toContain(`DIAG router pid ${process.pid}`);
    expect(lines).toContain("started by the test");
    expect(lines).toContain("never exits while a SAP GUI connection goes through it; exits 30 min after the last SAP GUI connection and the last reader are gone");
    expect(lines).toContain("readers: reader A");
    expect(lines).toContain("decoding: no traffic lost; everything read");
    // doctor, from another reader, sees the connection the router holds.
    const doctor = reader(l, "doctor");
    const checks = await doctor.doctor();
    const by = (name: string) => checks.find((c) => c.check === name);
    expect(by("DIAG router")).toMatchObject({ ok: true });
    expect(by("DIAG router")?.detail).toContain(`pid ${process.pid}`);
    expect(by("DIAG router")?.detail).toContain("reader A");
    expect(by("DIAG router lifetime")?.detail).toContain("exits 30 min after");
    expect(by("DIAG transport")?.detail).toContain("SNC");
    expect(by("SAP GUI connections")).toMatchObject({ ok: true });
    expect(by("SAP GUI connections")?.detail).toContain("(XYZ/100)");
    expect(by("DIAG decoding")).toMatchObject({ ok: true, detail: "no traffic lost; everything read" });
  });

  test("a port another program or user holds: doctor says what a routed entry would do (G3)", async () => {
    const busy = createServer();
    await new Promise<void>((r) => busy.listen(0, "127.0.0.1", () => r()));
    cleanups.push(() => void busy.close());
    const port = (busy.address() as { port: number }).port;
    const l = await lab({ port });
    expect(l.host.status().listening).toBe(false);
    const check = (await reader(l, "doctor").doctor()).find((c) => c.check === "DIAG router");
    expect(check?.ok).toBe(false);
    expect(check?.fix).toMatch(/another user/);
    expect(check?.fix).toBe(
      `Port ${port} is taken by another program or another user's server: a SAP Logon entry routed to 127.0.0.1:${port} sends your SAP GUI traffic to it. Set SAP_DIAG_PORT to a free port and use it in the entry before you log on.`,
    );
  });

  test("an SNC-encrypted connection stays an explicit unsupported capability", async () => {
    const l = await lab();
    const sap = await fakeSap();
    const a = reader(l, "reader A");
    const { sapSide } = await logon(l.host, sap, "Synthetic One");
    await until(async () => (await titles(a)).includes("Synthetic One"));
    const snc = screenMsg("Synthetic Secret");
    snc[4 + 7] = 3;
    sapSide.write(snc);
    await until(() => !!l.host.status().connections[0]?.decoding?.snc);
    const check = (await a.doctor()).find((c) => c.check === "DIAG decoding");
    expect(check?.ok).toBe(false);
    expect(check?.fix).toContain("encrypted with SNC, which the DIAG method cannot read (not supported)");
    expect(statusLines(l.host.status()).join("\n")).toContain("cannot read (not supported)");
  });

  test("settings that differ from the router's are said", async () => {
    const l = await lab({ idleMs: 30 * 60_000 });
    const s = sapguiDiagSurface({ ...l.env, SAP_DIAG_IDLE: "5" }, { transport: noInput, router: "shared", client: "other", log: () => {}, spawn: l.spawn });
    cleanups.push(() => s.close?.());
    const check = (await s.doctor()).find((c) => c.check === "DIAG router settings");
    expect(check?.ok).toBe(true);
    expect(check?.detail).toContain("SAP_DIAG_IDLE is 30 in the router (set by the reader that started it), 5 here");
    // A capture asked for here and not done by the router is a ✗.
    const capture = sapguiDiagSurface({ ...l.env, SAP_DIAG_CAPTURE: join(tmpdir(), "nowhere") }, { transport: noInput, router: "shared", client: "capture", log: () => {}, spawn: l.spawn });
    cleanups.push(() => capture.close?.());
    const c = (await capture.doctor()).find((x) => x.check === "DIAG router settings");
    expect(c?.ok).toBe(false);
    expect(c?.detail).toContain("SAP_DIAG_CAPTURE is off there, on here");
  });

  test("a logon too long ago for a new reader is said, with what to do", async () => {
    const l = await lab({ historyLimit: 2000 });
    const sap = await fakeSap();
    const a = await attachedReader(l, "reader A");
    const { sapSide } = await logon(l.host, sap, "Synthetic One");
    for (let i = 0; i < 5; i++) sapSide.write(screenMsg(`Synthetic ${i} ${"x".repeat(600)}`));
    await until(() => l.host.status().connections[0]?.replayable === false);
    // A, attached from the start, goes on reading it.
    await until(async () => (await titles(a)).some((t) => t?.startsWith("Synthetic 4")));
    const late = reader(l, "late");
    expect(await titles(late)).toEqual([]);
    expect(late.whenEmpty?.()).toContain("log on again in SAP GUI");
    const check = (await late.doctor()).find((c) => c.check === "SAP GUI connections to read");
    expect(check?.ok).toBe(false);
    expect(check?.fix).toContain("Log on again");
  });
});

describe("deliberate shutdown and reconnect", () => {
  test("stop ends the routed logons and tells the readers; the next look starts a router again", async () => {
    const l = await lab();
    const sap = await fakeSap();
    const b = reader(l, "reader B");
    const { closed } = await logon(l.host, sap, "Synthetic One");
    await until(async () => (await titles(b)).includes("Synthetic One"));
    const out: string[] = [];
    const code = await diagRouterCommand(["stop"], { env: l.env, out: (x) => out.push(x), err: (x) => out.push(x) });
    expect(code).toBe(0);
    expect(out.join("\n")).toContain("1 SAP GUI connection(s) through it ended");
    await closed;
    await l.host.closed;
    await until(() => b.link?.state === "stopped");
    expect(b.link?.error).toContain("stopped by sap-ui-automation diag-router stop");
    // Nothing is shown of the stopped router's logon; the look starts a new router (the reader's spawn).
    expect(await titles(b)).toEqual([]);
    expect(l.hosts.length).toBe(2);
    const fresh = l.hosts[1] as RouterHost;
    expect(fresh.status().instance).not.toBe(l.host.status().instance);
    await logon(fresh, sap, "Synthetic Again");
    await until(async () => (await titles(b)).includes("Synthetic Again"));
  });

  test("diag-router status and start", async () => {
    const l = await lab();
    const out: string[] = [];
    const ctx = { env: l.env, out: (x: string) => out.push(x), err: (x: string) => out.push(x), spawn: l.spawn };
    expect(await diagRouterCommand(["status"], ctx)).toBe(0);
    expect(out.join("\n")).toContain("connections: none through the router.");
    out.length = 0;
    expect(await diagRouterCommand(["start"], ctx)).toBe(0);
    expect(out[0]).toBe("The DIAG router already runs.");
    expect(await diagRouterCommand(["nonsense"], ctx)).toBe(2);
  });

  test("diag-router: status says servers start it only with SAP_GUI_METHOD=diag (SAP-168); start warns on a Remote Desktop session (G3)", async () => {
    const out: string[] = [];
    // SESSIONNAME counts everywhere; on Windows the session asked of Windows would too.
    const say = { out: (x: string) => out.push(x), err: (x: string) => out.push(x), session: () => "RDP-Tcp#3" };
    // No router for the default port in this state folder.
    const empty = mkdtempSync(join(tmpdir(), "sapdiag-shared-"));
    cleanups.push(() => rmSync(empty, { recursive: true, force: true }));
    expect(await diagRouterCommand(["status"], { ...say, env: { SAP_CLI_STATE_DIR: empty, SESSIONNAME: "RDP-Tcp#3" } })).toBe(0);
    expect(out.join("\n")).toContain("No DIAG router runs for port 3298, and servers do not start it: it is opt-in and experimental: set SAP_GUI_METHOD=diag");
    out.length = 0;
    expect(await diagRouterCommand(["status"], { ...say, env: { SAP_CLI_STATE_DIR: empty, SAP_GUI_METHOD: "diag" } })).toBe(0);
    expect(out.join("\n")).toContain("No DIAG router runs for port 3298. The first server that reads SAP GUI through it starts it");
    // One that runs for the default port (its SAProuter on a port the system gave): start warns that other users reach it.
    const l = await lab({ env: { SAP_DIAG_PORT: "3298" } });
    out.length = 0;
    expect(await diagRouterCommand(["start"], { ...say, env: { SAP_CLI_STATE_DIR: l.env.SAP_CLI_STATE_DIR as string, SESSIONNAME: "RDP-Tcp#3" }, spawn: l.spawn })).toBe(0);
    expect(out[1]).toBe(
      "Careful: this is a Remote Desktop or Citrix session (RDP-Tcp#3). Another user's SAP Logon entry routed to 127.0.0.1:3298 reaches this router. To keep it yours, run sap-ui-automation diag-router stop, set SAP_DIAG_PORT to a port of your own, and route your entry to it.",
    );
    // With a port of the user's own, no warning.
    out.length = 0;
    expect(await diagRouterCommand(["start"], { ...say, env: { SAP_CLI_STATE_DIR: l.env.SAP_CLI_STATE_DIR as string, SESSIONNAME: "RDP-Tcp#3", SAP_DIAG_PORT: "3298" }, spawn: l.spawn })).toBe(0);
    expect(out.join("\n")).not.toContain("Careful");
  });
});

describe("when attaching fails", () => {
  /** A router that answers its status but refuses to attach, with this answer. */
  async function refusing(answer: Record<string, unknown>) {
    const dir = mkdtempSync(join(tmpdir(), "sapdiag-shared-"));
    const env = { SAP_CLI_STATE_DIR: dir, SAP_DIAG_PORT: String(nextPort++) };
    const address = routerAddress(env, Number(env.SAP_DIAG_PORT));
    const path = join(dir, "fake.sock");
    const fake = createServer((c) =>
      c.once("data", (d: Buffer) => {
        const req = JSON.parse(String(d)) as { op: string };
        c.end(`${JSON.stringify(req.op === "status" ? { ok: true, status: { instance: "fake" } } : answer)}\n`);
      }),
    );
    await new Promise<void>((r) => fake.listen(path, () => r()));
    writeFileSync(address.tokenFile, JSON.stringify({ token: "t", path }), { mode: 0o600 });
    let spawned = 0;
    const s = sapguiDiagSurface(env, { transport: noInput, router: "shared", client: "reader", log: () => {}, spawn: () => void spawned++ });
    cleanups.push(() => {
      s.close?.();
      fake.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
    });
    return { s, fake, env, address, spawned: () => spawned };
  }

  test("a router stopping as the link comes is tried again soon, and the next router is attached to", async () => {
    const f = await refusing({ ok: false, code: "bad-request", error: "The DIAG router is stopping." });
    expect(await titles(f.s)).toEqual([]);
    expect(f.s.link?.state).toBe("idle");
    expect(f.s.link?.error).toContain("stopping");
    f.fake.close();
    const host = await startRouterHost({ address: f.address, env: f.env, idleMs: 0, port: 0 });
    cleanups.push(() => host.close("test over"));
    await until(() => f.s.link?.state === "attached");
    expect(host.status().clients.map((c) => c.name)).toEqual(["reader"]);
  });

  test("a router of another protocol is not tried again at every look", async () => {
    const f = await refusing({ ok: false, code: "protocol", error: "This DIAG router speaks protocol 9." });
    await f.s.discover();
    expect(f.s.link?.state).toBe("failed");
    await f.s.discover();
    expect(f.s.link?.state).toBe("failed");
    expect(f.s.whenEmpty?.()).toContain("protocol 9");
    expect(f.spawned()).toBe(0);
  });
});

describe("the idle policy", () => {
  test("never exits while a connection or a reader is there; exits once both are gone for the idle time", async () => {
    const l = await lab({ idleMs: 150 });
    const sap = await fakeSap();
    const a = reader(l, "reader A");
    const { gui } = await logon(l.host, sap, "Synthetic One");
    await until(async () => (await titles(a)).includes("Synthetic One"));
    await a.close?.();
    // A connection and no reader: it stays.
    await sleep(300);
    expect(l.host.status().connections.length).toBe(1);
    expect(l.host.status().idle.exitsAt).toBeUndefined();
    gui.destroy();
    await until(() => l.host.status().connections.length === 0);
    expect(l.host.status().idle.exitsAt).toBeDefined();
    await l.host.closed;
  });

  test("a reader attached keeps it", async () => {
    const l = await lab({ idleMs: 150 });
    const a = reader(l, "reader A");
    await a.discover();
    await sleep(300);
    expect(l.host.status().clients.length).toBe(1);
  });
});

describe("settings", () => {
  test("SAP_DIAG_ROUTER and SAP_DIAG_IDLE", () => {
    expect(routerMode({})).toBe("shared");
    expect(routerMode({ SAP_DIAG_ROUTER: " Process " })).toBe("process");
    expect(() => routerMode({ SAP_DIAG_ROUTER: "daemon" })).toThrow("SAP_DIAG_ROUTER must be shared or process");
    expect(routerIdleMs({})).toBe(30 * 60_000);
    expect(routerIdleMs({ SAP_DIAG_IDLE: "0" })).toBe(0);
    expect(() => routerIdleMs({ SAP_DIAG_IDLE: "soon" })).toThrow("SAP_DIAG_IDLE");
  });
  test("a bad SAP_DIAG_IDLE is said by doctor, and no router is started", async () => {
    let spawned = 0;
    const dir = mkdtempSync(join(tmpdir(), "sapdiag-shared-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const s = sapguiDiagSurface({ SAP_CLI_STATE_DIR: dir, SAP_DIAG_IDLE: "soon" }, { transport: noInput, router: "shared", spawn: () => void spawned++ });
    const [check] = await s.doctor();
    expect(check?.detail).toContain("SAP_DIAG_IDLE");
    expect(spawned).toBe(0);
  });
  test("the reader's name follows the command", () => {
    expect(clientName(["node", "/x/dist/cli.js"])).toBe("MCP server");
    expect(clientName(["node", "/x/dist/cli.js", "daemon", "run"])).toBe("CLI daemon");
    expect(clientName(["node", "/x/dist/cli.js", "doctor"])).toBe("sap-ui-automation doctor");
    expect(clientName(["node", "/x/my-script.mjs"])).toBe("my-script.mjs");
  });
  test("one router per user and port: its files are in the private state directory", () => {
    const dir = mkdtempSync(join(tmpdir(), "sapdiag-addr-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const a = routerAddress({ SAP_CLI_STATE_DIR: dir }, 3298, "linux");
    expect(a.socket).toBe(join(dir, "diag-3298.sock"));
    expect(a.tokenFile).toBe(join(dir, "diag-3298.token"));
    expect(routerAddress({ SAP_CLI_STATE_DIR: dir }, 3299, "linux").socket).not.toBe(a.socket);
    // Windows: a pipe of a random name, published in the token file, so that no other user can take it first.
    expect(routerAddress({ SAP_CLI_STATE_DIR: dir }, 3298, "win32").socket).toBeUndefined();
  });
});
