/**
 * The shared DIAG router with real processes (the loopback reproduction of
 * backlog item D2): a reader process starts the router, SAP GUI logs on
 * through it, a second reader attaches, the first is killed, and the logon
 * and the second reader go on. Then a deliberate stop, and a reconnect that
 * starts a new router. SAP and SAP GUI are faked.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { connect, createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { alive } from "../../../src/core/local.js";
import { diagRouterCommand } from "../../../src/cli/diag-router.js";
import { sapguiDiagSurface } from "../../../src/surfaces/diag/index.js";
import { buildRoute, niFrame } from "../../../src/surfaces/diag/router.js";
import { askRouter, routerAddress, type RouterStatus } from "../../../src/surfaces/diag/shared.js";
import { END, message, screenHead } from "./decoder/build.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (ok: () => boolean | Promise<boolean>, ms = 10_000) => {
  for (const end = Date.now() + ms; !(await ok()); ) {
    if (Date.now() > end) throw new Error("timed out");
    await sleep(20);
  }
};
const screenMsg = (title: string) => message([...screenHead({ title }), END], { info: 1 });

/** Ends a process and every process under it, as a client that ends its server's tree does (`taskkill /T`, tree-kill): by parent pid. */
function killTree(pid: number): void {
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/T", "/F", "/PID", String(pid)], { windowsHide: true });
    return;
  }
  const under = new Map<number, number[]>();
  for (const line of spawnSync("ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8" }).stdout.split("\n")) {
    const [p, parent] = line.trim().split(/\s+/).map(Number);
    if (p && parent !== undefined) under.set(parent, [...(under.get(parent) ?? []), p]);
  }
  const tree = [pid];
  for (let i = 0; i < tree.length; i++) tree.push(...(under.get(tree[i] as number) ?? []));
  for (const p of tree)
    try {
      process.kill(p, "SIGKILL");
    } catch {}
}

async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
  const port = (s.address() as { port: number }).port;
  await new Promise((r) => s.close(r));
  return port;
}

const dir = mkdtempSync(join(tmpdir(), "sapdiag-proc-"));
const routers = new Set<number>();
const children: ChildProcess[] = [];
const sockets: Socket[] = [];
let env: Record<string, string | undefined> = {};

afterAll(async () => {
  for (const s of sockets) s.destroy();
  const waits: Promise<unknown>[] = [];
  for (const c of children) {
    if (c.exitCode === null && c.signalCode === null) {
      waits.push(new Promise((r) => c.once("exit", r)));
      try {
        c.kill("SIGKILL");
      } catch {}
    }
  }
  await askRouter(routerAddress(env, Number(env.SAP_DIAG_PORT)), { op: "stop", by: "the test's cleanup" }).catch(() => undefined);
  for (const pid of routers) {
    if (alive(pid)) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {}
    }
  }
  await Promise.race([Promise.all(waits), sleep(3_000)]);
  for (const pid of routers) await until(() => !alive(pid), 3_000).catch(() => {});
  // Windows can keep the folder locked briefly after a killed process; a temp folder left
  // behind is harmless, a failed cleanup is not a failed test.
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  } catch {}
});

async function status(): Promise<RouterStatus> {
  const r = await askRouter(routerAddress(env, Number(env.SAP_DIAG_PORT)), { op: "status" });
  if (!r?.ok || !("status" in r)) throw new Error("the router does not answer");
  routers.add(r.status.pid);
  return r.status;
}

describe("the shared router across processes", () => {
  test("the reader that started the router exits; the logon and the other reader go on; stop and reconnect", async () => {
    const port = await freePort();
    env = { ...process.env, SAP_CLI_STATE_DIR: dir, SAP_DIAG_PORT: String(port), SAP_DIAG_IDLE: "1" };
    // The fake SAP.
    const sapSocks: Socket[] = [];
    const got: Buffer[] = [];
    const sap = createServer((c) => {
      sapSocks.push(c);
      sockets.push(c);
      c.on("data", (d: Buffer) => got.push(d));
      c.on("error", () => {});
    });
    await new Promise<void>((r) => sap.listen(0, "127.0.0.1", () => r()));
    const sapPort = (sap.address() as { port: number }).port;
    const logon = async (title: string) => {
      const before = sapSocks.length;
      const gui = await new Promise<Socket>((r) => {
        const s = connect({ host: "127.0.0.1", port }, () => r(s));
      });
      sockets.push(gui);
      gui.on("data", () => {});
      gui.on("error", () => {});
      let closed = false;
      gui.once("close", () => (closed = true));
      gui.write(niFrame(buildRoute({ version: 2, niVersion: 0x28, talkMode: 0, hops: [{ host: "127.0.0.1", service: "0", password: "" }, { host: "127.0.0.1", service: String(sapPort), password: "" }], next: 1 })));
      await until(() => sapSocks.length > before);
      const sapSide = sapSocks[sapSocks.length - 1] as Socket;
      sapSide.write(screenMsg(title));
      return { gui, sapSide, closed: () => closed };
    };

    // Reader A, in its own process, starts the router.
    const a = spawn(process.execPath, [join(import.meta.dir, "reader-proc.ts")], { env: env as NodeJS.ProcessEnv, stdio: ["ignore", "pipe", "inherit"] });
    children.push(a);
    const lines: { state?: string; titles: string[] }[] = [];
    let partial = "";
    a.stdout?.on("data", (d: Buffer) => {
      partial += d.toString();
      for (let nl = partial.indexOf("\n"); nl >= 0; nl = partial.indexOf("\n")) {
        lines.push(JSON.parse(partial.slice(0, nl)));
        partial = partial.slice(nl + 1);
      }
    });
    await until(() => lines.some((l) => l.state === "attached"));
    const first = await status();
    expect(first.pid).not.toBe(a.pid);
    expect(first.startedBy).toBe(`reader process (pid ${a.pid})`);
    expect(first.listening).toBe(true);

    // SAP GUI logs on through it; A reads the logon.
    const one = await logon("Synthetic One");
    await until(() => lines.some((l) => l.titles.includes("Synthetic One")));

    // Reader B, this process, comes second and reads the same logon: no second router.
    const b = sapguiDiagSurface(env, { transport: { request: async () => ({}) as never, close() {} }, router: "shared", client: "test process", log: () => {} });
    expect((await b.discover()).map((x) => x.title)).toEqual(["Synthetic One"]);
    expect((await status()).pid).toBe(first.pid);
    expect((await status()).clients.map((c) => c.name).sort()).toEqual(["reader process", "test process"]);

    // The owner of today's router would be A: killing A dropped the logon. Now it stays, even when A's whole
    // process tree is ended, as some clients end their server's: the router has no parent in it.
    const exited = new Promise((r) => a.once("exit", r));
    killTree(a.pid as number);
    await exited;
    await until(async () => (await status()).clients.length === 1);
    expect((await status()).pid).toBe(first.pid);
    await sleep(200);
    expect(one.closed()).toBe(false);
    one.sapSide.write(screenMsg("Synthetic Two"));
    await until(async () => (await b.discover()).some((x) => x.title === "Synthetic Two"));
    one.gui.write("after A");
    await until(() => Buffer.concat(got).toString().includes("after A"));
    expect((await status()).connections.length).toBe(1);

    // A deliberate stop ends the logon and the router process.
    const out: string[] = [];
    expect(await diagRouterCommand(["stop"], { env, out: (x) => out.push(x), err: (x) => out.push(x) })).toBe(0);
    await until(() => one.closed());
    await until(() => !alive(first.pid));
    await until(() => b.link?.state === "stopped");

    // Reconnect: the next look starts a new router, and a new logon is read.
    expect(await b.discover()).toEqual([]);
    const second = await status();
    expect(second.pid).not.toBe(first.pid);
    expect(second.instance).not.toBe(first.instance);
    await logon("Synthetic Three");
    await until(async () => (await b.discover()).some((x) => x.title === "Synthetic Three"));
    await b.close?.();
    // The router's log says who started and stopped what.
    const log = readFileSync(routerAddress(env, port).logFile, "utf8");
    expect(log).toContain("stopping: stopped by sap-ui-automation diag-router stop");
    expect(log).toContain(`listening on 127.0.0.1:${port}`);
    sap.close();
  }, 60_000);

  test("SAP_DIAG_ROUTER=process keeps the old lifetime: the logon drops when its process exits", async () => {
    const port = await freePort();
    const own = { ...process.env, SAP_CLI_STATE_DIR: dir, SAP_DIAG_PORT: String(port), SAP_DIAG_ROUTER: "process" };
    const sap = createServer((c) => {
      sockets.push(c);
      c.on("error", () => {});
      c.write(screenMsg("Synthetic Own"));
    });
    await new Promise<void>((r) => sap.listen(0, "127.0.0.1", () => r()));
    const a = spawn(process.execPath, [join(import.meta.dir, "reader-proc.ts")], { env: own as NodeJS.ProcessEnv, stdio: ["ignore", "pipe", "inherit"] });
    children.push(a);
    let seen = "";
    a.stdout?.on("data", (d: Buffer) => (seen += d.toString()));
    await until(() => seen.includes("titles"));
    const gui = await new Promise<Socket>((r) => {
      const s = connect({ host: "127.0.0.1", port }, () => r(s));
    });
    sockets.push(gui);
    gui.on("data", () => {});
    gui.on("error", () => {});
    const closed = new Promise((r) => gui.once("close", r));
    gui.write(niFrame(buildRoute({ version: 2, niVersion: 0x28, talkMode: 0, hops: [{ host: "127.0.0.1", service: "0", password: "" }, { host: "127.0.0.1", service: String((sap.address() as { port: number }).port), password: "" }], next: 1 })));
    await until(() => seen.includes("Synthetic Own"));
    a.kill("SIGKILL");
    await closed;
    sap.close();
  }, 30_000);
});
