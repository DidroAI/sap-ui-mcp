/**
 * router-lab.ts: checks the shared DIAG router (backlog item D2) with real
 * processes, and writes what it found to a report.
 *
 *   bun scripts/diag-dev/router-lab.ts synthetic [--keep]
 *     No SAP: a fake SAP and a fake SAP GUI on loopback, the real router
 *     process, readers in processes of their own. Runs anywhere; on Windows it
 *     also checks that the router outlives a client host whose process ends
 *     the way an Electron app's does (its children go with its job). A state
 *     folder and a free port of its own: nothing of yours is touched. --keep
 *     leaves the state folder (the router's log is there).
 *
 *   bun scripts/diag-dev/router-lab.ts live
 *     The real SAP GUI, with a person: run it on the Windows lab machine, in
 *     the desktop session, with the SAP Logon entry routed through
 *     /H/127.0.0.1/S/3298 (SAP_DIAG_PORT). It asks for each SAP GUI step
 *     (log on, open a transaction, quit the MCP client...) and checks the
 *     router's side. It sends nothing to SAP GUI. Run it with SAP_DIAG_IDLE=1
 *     and no router running to also check the idle exit.
 *
 * Checks: a reader starts the router; SAP GUI logs on through it; a second
 * reader reads the same logon; the reader that started the router exits and
 * the logon stays; a client host closes and the router stays; the status
 * (owner, readers, transport, decoding, idle policy); SNC said unsupported;
 * a deliberate stop; a reconnect; the idle exit.
 *
 * The report (diag-router-lab-<time>.json in the temp folder, its path printed)
 * holds SAP system names and SAP GUI window titles in live mode: keep it local.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { diagRouterCommand } from "../../src/cli/diag-router.js";
import { alive } from "../../src/core/local.js";
import { sapguiDiagSurface } from "../../src/surfaces/diag/index.js";
import { diagPort } from "../../src/surfaces/diag/port.js";
import { buildRoute, niFrame } from "../../src/surfaces/diag/router.js";
import { askRouter, routerAddress, type RouterStatus, statusLines } from "../../src/surfaces/diag/shared.js";
import { END, message, screenHead } from "../../test/surfaces/diag/decoder/build.js";

const SELF = fileURLToPath(import.meta.url);
const [mode = "", ...rest] = process.argv.slice(2);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const noInput = { request: async () => ({}) as never, close() {} };

// ---- the reader and host processes ----

interface Seen {
  name: string;
  pid: number;
  state: string | undefined;
  error: string | undefined;
  sessions: { title: string | undefined; system: string | undefined; client: string | undefined; transaction: string | undefined }[];
}

/** `reader <name>`: a DIAG surface on the shared router, a JSON line whenever what it sees changes. */
async function readerMain(name: string): Promise<void> {
  // Ends with the lab, whatever happens to a host in between (Ctrl+C, a lab that failed).
  const lab = Number(process.env.ROUTER_LAB_PID);
  setInterval(() => lab && !alive(lab) && process.exit(0), 1000);
  const s = sapguiDiagSurface(process.env, { transport: noInput, router: "shared", client: name, log: () => {} });
  let last = "";
  for (;;) {
    const sessions = (await s.discover()).map((x) => ({ title: x.title, system: x.system, client: x.client, transaction: x.transaction }));
    const line = JSON.stringify({ name, pid: process.pid, state: s.link?.state, error: s.link?.error, sessions } satisfies Seen);
    if (line !== last) process.stdout.write(`${(last = line)}\n`);
    await sleep(300);
  }
}

/** `host <name>`: an MCP client in miniature. It starts a reader as a plain child (in its job on Windows, as Electron does) and waits. */
function hostMain(name: string): void {
  spawn(process.execPath, [SELF, "reader", name], { stdio: ["ignore", "inherit", "inherit"] });
  setInterval(() => {}, 60_000);
}

const running = new Set<Reader>();
const endAll = () => {
  for (const r of running) r.proc.kill("SIGKILL");
};
process.on("SIGINT", () => (endAll(), process.exit(130)));

class Reader {
  readonly seen: Seen[] = [];
  readonly proc: ChildProcess;
  readonly exited: Promise<void>;
  constructor(
    readonly name: string,
    env: NodeJS.ProcessEnv,
    via: "reader" | "host" = "reader",
  ) {
    this.proc = spawn(process.execPath, [SELF, via, name], { env: { ...env, ROUTER_LAB_PID: String(process.pid) }, stdio: ["ignore", "pipe", "inherit"] });
    running.add(this);
    this.proc.once("exit", () => running.delete(this));
    this.exited = new Promise((r) => this.proc.once("exit", () => r()));
    let partial = "";
    this.proc.stdout?.on("data", (d: Buffer) => {
      partial += d.toString();
      for (let nl = partial.indexOf("\n"); nl >= 0; nl = partial.indexOf("\n")) {
        try {
          this.seen.push(JSON.parse(partial.slice(0, nl)) as Seen);
        } catch {}
        partial = partial.slice(nl + 1);
      }
    });
  }
  get last(): Seen | undefined {
    return this.seen[this.seen.length - 1];
  }
  /** The reader's own pid (under a host, not the host's). */
  get pid(): number | undefined {
    return this.last?.pid;
  }
  async until(what: string, ok: (s: Seen) => boolean, ms: number): Promise<Seen> {
    for (const end = Date.now() + ms; ; await sleep(100)) {
      const s = this.last;
      if (s && ok(s)) return s;
      if (Date.now() > end) throw new Error(`${this.name}: ${what} did not come within ${ms / 1000} s (it last saw ${JSON.stringify(s ?? "nothing")})`);
    }
  }
  /** Ends the process at once, as a client ends its server (TerminateProcess on Windows: that process only). */
  async kill(): Promise<void> {
    this.proc.kill("SIGKILL");
    await this.exited;
  }
}

// ---- the report ----

class Skip extends Error {}
interface Result {
  check: string;
  result: "pass" | "fail" | "skipped";
  detail: string;
}
const results: Result[] = [];

async function check(name: string, fn: () => Promise<string>): Promise<boolean> {
  try {
    const detail = await fn();
    results.push({ check: name, result: "pass", detail });
    console.log(`✓ ${name}: ${detail}`);
    return true;
  } catch (e) {
    const skipped = e instanceof Skip;
    results.push({ check: name, result: skipped ? "skipped" : "fail", detail: (e as Error).message });
    console.log(`${skipped ? "–" : "✗"} ${name}: ${(e as Error).message}`);
    return false;
  }
}

function report(extra: Record<string, unknown>): number {
  // A new folder only this user can open (mkdtemp: 0700), and the file 0600: a live report names SAP systems and windows.
  const dir = mkdtempSync(join(tmpdir(), `diag-router-lab-${new Date().toISOString().replace(/[:.]/g, "-")}-`));
  const file = join(dir, "report.json");
  writeFileSync(file, `${JSON.stringify({ mode, at: new Date().toISOString(), platform: `${process.platform} ${process.arch}`, runtime: process.versions.bun ? `bun ${process.versions.bun}` : `node ${process.versions.node}`, results, ...extra }, null, 2)}\n`, { mode: 0o600, flag: "wx" });
  const failed = results.filter((r) => r.result === "fail").length;
  console.log(`\n${results.filter((r) => r.result === "pass").length} passed, ${failed} failed, ${results.filter((r) => r.result === "skipped").length} skipped. Report: ${file}`);
  return failed ? 1 : 0;
}

function expect(ok: unknown, what: string): void {
  if (!ok) throw new Error(what);
}

async function statusOf(env: NodeJS.ProcessEnv): Promise<RouterStatus | undefined> {
  const r = await askRouter(routerAddress(env, diagPort(env.SAP_DIAG_PORT)), { op: "status" }).catch(() => undefined);
  return r?.ok && "status" in r ? r.status : undefined;
}

async function untilStatus(env: NodeJS.ProcessEnv, what: string, ok: (s: RouterStatus | undefined) => boolean, ms: number): Promise<RouterStatus | undefined> {
  for (const end = Date.now() + ms; ; await sleep(200)) {
    const s = await statusOf(env);
    if (ok(s)) return s;
    if (Date.now() > end) throw new Error(`${what} did not come within ${ms / 1000} s`);
  }
}

const titles = (s: Seen) => s.sessions.map((x) => x.title ?? "").join(" | ");

// ---- synthetic: no SAP ----

async function synthetic(): Promise<number> {
  const keep = rest.includes("--keep");
  const dir = mkdtempSync(join(tmpdir(), "diag-router-lab-"));
  const free = createServer();
  await new Promise<void>((r) => free.listen(0, "127.0.0.1", () => r()));
  const port = (free.address() as { port: number }).port;
  await new Promise((r) => free.close(r));
  // SAP_DIAG_IDLE 0.05 min: the idle exit after 3 s.
  const env: NodeJS.ProcessEnv = { ...process.env, SAP_CLI_STATE_DIR: dir, SAP_DIAG_PORT: String(port), SAP_DIAG_IDLE: "0.05", SAP_DIAG_ROUTER: "shared", SAP_DIAG_CAPTURE: "" };
  console.log(`state folder ${dir}, router port ${port}\n`);

  const sapSocks: Socket[] = [];
  const toSap: Buffer[] = [];
  const sap: Server = createServer((c) => {
    sapSocks.push(c);
    c.on("data", (d: Buffer) => toSap.push(d));
    c.on("error", () => {});
  });
  await new Promise<void>((r) => sap.listen(0, "127.0.0.1", () => r()));
  const sapPort = (sap.address() as { port: number }).port;
  const screen = (title: string, snc = false) => {
    const m = message([...screenHead({ title }), END], { info: 1 });
    if (snc) m[4 + 7] = 2;
    return m;
  };
  const guis: { sock: Socket; closed: () => boolean; sapSide: Socket }[] = [];
  const logon = async (title: string, snc = false) => {
    const before = sapSocks.length;
    const sock = await new Promise<Socket>((r, j) => {
      const s = connect({ host: "127.0.0.1", port }, () => r(s));
      s.once("error", j);
    });
    sock.on("data", () => {});
    sock.on("error", () => {});
    let closed = false;
    sock.once("close", () => (closed = true));
    sock.write(niFrame(buildRoute({ version: 2, niVersion: 0x28, talkMode: 0, hops: [{ host: "127.0.0.1", service: "0", password: "" }, { host: "127.0.0.1", service: String(sapPort), password: "" }], next: 1 })));
    for (const end = Date.now() + 5000; sapSocks.length <= before; await sleep(20)) if (Date.now() > end) throw new Error("the router did not route the logon to the fake SAP");
    const sapSide = sapSocks[sapSocks.length - 1] as Socket;
    sapSide.write(screen(title, snc));
    const g = { sock, closed: () => closed, sapSide };
    guis.push(g);
    return g;
  };

  const readers: Reader[] = [];
  const routers = new Set<number>();
  const note = (s: RouterStatus | undefined) => (s && routers.add(s.pid), s);
  let one: Awaited<ReturnType<typeof logon>> | undefined;
  let a: Reader | undefined;
  let b: Reader | undefined;
  try {
    await check("a reader starts the router", async () => {
      a = new Reader("reader A", env);
      readers.push(a);
      await a.until("attached", (s) => s.state === "attached", 20_000);
      const s = note(await statusOf(env));
      expect(s, "no router answers");
      expect(s?.pid !== a.pid, `the router runs in the reader's process (pid ${s?.pid})`);
      expect(s?.startedBy === `reader A (pid ${a.pid})`, `started by "${s?.startedBy}"`);
      expect(s?.listening, `not listening: ${s?.listenError?.message}`);
      return `router pid ${s?.pid}, started by ${s?.startedBy}, listening on 127.0.0.1:${s?.port}`;
    });
    await check("SAP GUI logs on through it", async () => {
      one = await logon("Lab One");
      const seen = await (a as Reader).until("the logon", (s) => titles(s).includes("Lab One"), 10_000);
      return `reader A sees "${titles(seen)}" (${seen.sessions[0]?.system}/${seen.sessions[0]?.client})`;
    });
    await check("a second reader reads the same logon", async () => {
      b = new Reader("reader B", env);
      readers.push(b);
      await b.until("the logon", (s) => titles(s).includes("Lab One"), 15_000);
      const s = await statusOf(env);
      expect(s && routers.has(s.pid), `a second router (pid ${s?.pid})`);
      const names = s?.clients.map((c) => c.name).sort() ?? [];
      expect(names.join(",") === "reader A,reader B", `readers ${names.join(", ")}`);
      return `same router, readers: ${names.join(", ")}`;
    });
    await check("the reader that started the router exits; the logon stays", async () => {
      await (a as Reader).kill();
      await untilStatus(env, "reader A detached", (s) => s?.clients.length === 1, 5000);
      await sleep(500);
      expect(!one?.closed(), "SAP GUI's connection was closed");
      one?.sapSide.write(screen("Lab Two"));
      await (b as Reader).until("the next screen", (s) => titles(s).includes("Lab Two"), 10_000);
      one?.sock.write("after A");
      for (const end = Date.now() + 5000; !Buffer.concat(toSap).toString("latin1").includes("after A"); await sleep(20)) if (Date.now() > end) throw new Error("SAP GUI's bytes no longer reach SAP");
      return "SAP GUI stayed connected, reader B read the next screen, SAP GUI's bytes still reach SAP";
    });
    await check("a client host closes; the router stays", async () => {
      // An MCP client in miniature: its server (a reader) is a plain child of it. Ended at once, as an app that quits.
      const c = new Reader("reader C", env, "host");
      readers.push(c);
      await c.until("the logon", (s) => titles(s).includes("Lab Two"), 15_000);
      const pid = c.pid as number;
      await c.kill();
      await sleep(1000);
      const withHost = !alive(pid);
      if (!withHost) process.kill(pid, "SIGKILL");
      await untilStatus(env, "reader C detached", (s) => s?.clients.length === 1, 5000);
      const s = await statusOf(env);
      expect(s && routers.has(s.pid), "the router is gone");
      expect(!one?.closed(), "SAP GUI's connection was closed");
      return `${withHost ? "the reader ended with its host (a job that kills on close, as on Windows)" : "the reader outlived its host (no kill-on-close job on this platform: ended here)"}; the router and the logon stayed`;
    });
    await check("the status names the owner, readers, transport, decoding and idle policy", async () => {
      const s = await statusOf(env);
      expect(s, "no status");
      const text = statusLines(s as RouterStatus).join("\n");
      for (const want of [`DIAG router pid ${s?.pid}`, "started by reader A", "SNC-encrypted connections are relayed but cannot be read (not supported)", "never exits while a SAP GUI connection goes through it", "readers: reader B", "decoding: no traffic lost; everything read"]) expect(text.includes(want), `the status does not say "${want}":\n${text}`);
      console.log(text.replace(/^/gm, "    "));
      return "owner, readers, transport, connection, decoding and idle policy are all said";
    });
    await check("an SNC-encrypted connection is relayed and said unsupported", async () => {
      const snc = await logon("Lab Secret", true);
      const s = await untilStatus(env, "the SNC note", (x) => !!x?.connections.some((c) => c.decoding?.snc), 5000);
      expect(!snc.closed(), "the SNC logon was not relayed");
      const doctor = sapguiDiagSurface(env, { transport: noInput, router: "shared", client: "lab doctor", log: () => {} });
      const decoding = (await doctor.doctor()).find((c) => c.check === "DIAG decoding");
      await doctor.close?.();
      expect(decoding && !decoding.ok && decoding.fix?.includes("not supported"), `doctor said ${JSON.stringify(decoding)}`);
      snc.sock.destroy();
      return `connection ${s?.connections.find((c) => c.decoding?.snc)?.id} relayed; doctor: ${decoding?.fix}`;
    });
    let first: RouterStatus | undefined;
    await check("a deliberate stop ends the logons and the router", async () => {
      first = await statusOf(env);
      const out: string[] = [];
      const code = await diagRouterCommand(["stop"], { env, out: (x) => out.push(x), err: (x) => out.push(x) });
      expect(code === 0, out.join(" "));
      for (const end = Date.now() + 5000; !one?.closed(); await sleep(20)) if (Date.now() > end) throw new Error("SAP GUI's connection stayed open");
      for (const end = Date.now() + 5000; alive(first?.pid ?? 0); await sleep(50)) if (Date.now() > end) throw new Error(`the router process ${first?.pid} did not exit`);
      await (b as Reader).until("the stop", (s) => s.state === "stopped" || s.state === "attached", 5000);
      return `${out.join(" ")} The router process ${first?.pid} exited.`;
    });
    await check("a reconnect starts a new router and reads a new logon", async () => {
      const s = note(await untilStatus(env, "a new router", (x) => !!x && x.pid !== first?.pid, 15_000));
      expect(s?.startedBy === `reader B (pid ${b?.pid})`, `started by "${s?.startedBy}"`);
      await logon("Lab Three");
      await (b as Reader).until("the new logon", (x) => titles(x).includes("Lab Three"), 10_000);
      return `router pid ${s?.pid}, started by ${s?.startedBy}; reader B reads the new logon`;
    });
    await check("the idle exit: none while a connection is there, then after SAP_DIAG_IDLE", async () => {
      const s = await statusOf(env);
      await (b as Reader).kill();
      await sleep(4000);
      expect(await statusOf(env), "the router exited while SAP GUI was still connected");
      for (const g of guis) g.sock.destroy();
      const t = Date.now();
      for (const end = Date.now() + 15_000; alive(s?.pid ?? 0); await sleep(100)) if (Date.now() > end) throw new Error("the router did not exit");
      return `stayed while a connection was open with no reader; exited ${((Date.now() - t) / 1000).toFixed(1)} s after the last connection (SAP_DIAG_IDLE=0.05, 3 s)`;
    });
  } finally {
    for (const r of readers) r.proc.kill("SIGKILL");
    for (const g of guis) g.sock.destroy();
    for (const s of sapSocks) s.destroy();
    sap.close();
    await askRouter(routerAddress(env, port), { op: "stop", by: "the lab's cleanup" }).catch(() => undefined);
    await sleep(300);
    for (const pid of routers) if (alive(pid)) process.kill(pid, "SIGKILL");
  }
  let log = "";
  try {
    log = readFileSync(routerAddress(env, port).logFile, "utf8");
  } catch {}
  if (!keep) rmSync(dir, { recursive: true, force: true });
  return report({ routerLog: log.split("\n").filter(Boolean) });
}

// ---- live: the real SAP GUI, with a person ----

async function live(): Promise<number> {
  const env: NodeJS.ProcessEnv = { ...process.env, SAP_DIAG_ROUTER: "shared" };
  const port = diagPort(env.SAP_DIAG_PORT);
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const ask = async (what: string): Promise<string> => (await rl.question(`\n>> ${what}\n   Enter when done, "skip" to skip, "no" if it did not happen: `)).trim().toLowerCase();
  const person = async (what: string): Promise<void> => {
    const a = await ask(what);
    if (a === "skip") throw new Skip("skipped by the person");
    if (a === "no" || a === "n") throw new Error(`the person says no: ${what}`);
  };
  const readers: Reader[] = [];
  let a: Reader | undefined;
  let b: Reader | undefined;
  const before = await statusOf(env);
  console.log(before ? `A DIAG router already runs (pid ${before.pid}, started by ${before.startedBy}): the checks use it.` : "No DIAG router runs: reader A will start it.");
  try {
    await check("a reader starts (or finds) the router", async () => {
      a = new Reader("lab reader A", env);
      readers.push(a);
      await a.until("attached", (s) => s.state === "attached", 30_000);
      const s = await statusOf(env);
      expect(s?.listening, `not listening on 127.0.0.1:${port}: ${s?.listenError?.message}`);
      return `router pid ${s?.pid} (${s?.version}), started by ${s?.startedBy}, listening on 127.0.0.1:${s?.port}`;
    });
    await check("SAP GUI logs on through it", async () => {
      console.log(`\n   In SAP Logon, use an entry whose SAProuter string starts with /H/127.0.0.1/S/${port} and log on.`);
      const seen = await (a as Reader).until("a logon through the router", (s) => s.sessions.length > 0, 10 * 60_000);
      return `reader A sees "${titles(seen)}" (${seen.sessions[0]?.system}/${seen.sessions[0]?.client})`;
    });
    await check("a second reader reads the same logon", async () => {
      b = new Reader("lab reader B", env);
      readers.push(b);
      const seen = await b.until("the logon", (s) => s.sessions.length > 0, 60_000);
      const s = await statusOf(env);
      return `reader B sees "${titles(seen)}"; readers: ${s?.clients.map((c) => `${c.name} (pid ${c.pid})`).join(", ")}`;
    });
    await check("the reader that started the router exits; the logon stays", async () => {
      await (a as Reader).kill();
      await untilStatus(env, "reader A detached", (s) => !s?.clients.some((c) => c.name === "lab reader A"), 10_000);
      const was = titles((b as Reader).last as Seen);
      await person("In SAP GUI, open another transaction (for example /nSU3, or Enter on the current screen). Is SAP GUI still connected?");
      const seen = await (b as Reader).until("the next screen", (s) => titles(s) !== was || s.sessions.some((x) => x.transaction), 30_000);
      const s = await statusOf(env);
      expect((s?.connections.length ?? 0) > 0, "the router lists no connection");
      return `SAP GUI stayed connected; reader B now sees "${titles(seen)}"`;
    });
    await check("an MCP client quits; the router and the logon stay", async () => {
      await person("If an MCP client runs with this server and SAP_GUI_METHOD=diag (Claude Desktop, ...), make it read SAP once (sap_sessions), then quit it completely, tray icon too. Is SAP GUI still connected?");
      const s = await statusOf(env);
      expect(s, "no router answers");
      expect((s?.connections.length ?? 0) > 0, "the router lists no connection");
      return `router pid ${s?.pid} still up with ${s?.connections.length} connection(s); readers: ${s?.clients.map((c) => c.name).join(", ")}`;
    });
    await check("the status names the owner, readers, transport, decoding and idle policy", async () => {
      const s = await statusOf(env);
      expect(s, "no status");
      console.log(statusLines(s as RouterStatus).join("\n").replace(/^/gm, "    "));
      const doctor = sapguiDiagSurface(env, { transport: noInput, router: "shared", client: "lab doctor", log: () => {} });
      const checks = await doctor.doctor();
      await doctor.close?.();
      for (const c of checks) console.log(`    ${c.ok ? "✓" : "✗"} ${c.check}: ${c.detail}${!c.ok && c.fix ? ` → ${c.fix}` : ""}`);
      await person("Do the status and doctor lines above say who owns the router, its readers, the transport (SNC unsupported), each connection with its system, the decoding and the idle policy?");
      return `doctor: ${checks.map((c) => `${c.ok ? "✓" : "✗"} ${c.check}`).join(", ")}`;
    });
    await check("an SNC-encrypted connection is said unsupported", async () => {
      await person("If you have a connection entry with SNC, route it through the router too and log on with it (else skip).");
      const s = await untilStatus(env, "the SNC note", (x) => !!x?.connections.some((c) => c.decoding?.snc), 60_000);
      return `connection ${s?.connections.find((c) => c.decoding?.snc)?.target} is relayed and said unsupported`;
    });
    let first: RouterStatus | undefined;
    await check("a deliberate stop ends the logons and the router", async () => {
      first = await statusOf(env);
      await person("Next the router is stopped: the SAP GUI logons through it drop. Go on?");
      const out: string[] = [];
      expect((await diagRouterCommand(["stop"], { env, out: (x) => out.push(x), err: (x) => out.push(x) })) === 0, out.join(" "));
      for (const end = Date.now() + 10_000; alive(first?.pid ?? 0); await sleep(100)) if (Date.now() > end) throw new Error(`the router process ${first?.pid} did not exit`);
      await person("Does SAP GUI say that the connection was lost?");
      return `${out.join(" ")} The router process exited.`;
    });
    await check("a reconnect starts a new router and reads a new logon", async () => {
      const s = await untilStatus(env, "a new router", (x) => !!x && x.pid !== first?.pid, 30_000);
      console.log(`\n   Log on again in SAP GUI through the router (router pid ${s?.pid}, started by ${s?.startedBy}).`);
      const seen = await (b as Reader).until("the new logon", (x) => x.sessions.length > 0, 10 * 60_000);
      return `new router pid ${s?.pid}; reader B reads "${titles(seen)}"`;
    });
    await check("the idle exit", async () => {
      const s = await statusOf(env);
      if (!s?.idle.minutes || s.idle.minutes > 2) throw new Skip(`the router's SAP_DIAG_IDLE is ${s?.idle.minutes ?? "?"} min: run the lab with SAP_DIAG_IDLE=1 and no router running to check it`);
      await (b as Reader).kill();
      await person("Log off in SAP GUI (or close the connection), and close any other MCP client reading SAP.");
      const t = Date.now();
      for (const end = Date.now() + (s.idle.minutes + 1) * 60_000; alive(s.pid); await sleep(500)) if (Date.now() > end) throw new Error("the router did not exit");
      return `exited ${Math.round((Date.now() - t) / 1000)} s after the last connection and reader (SAP_DIAG_IDLE=${s.idle.minutes})`;
    });
  } finally {
    rl.close();
    for (const r of readers) r.proc.kill("SIGKILL");
  }
  const s = await statusOf(env);
  let log = "";
  try {
    log = readFileSync(routerAddress(env, port).logFile, "utf8");
  } catch {}
  return report({ router: s ? statusLines(s) : "not running", routerLog: log.split("\n").filter(Boolean).slice(-40) });
}

// ---- main ----

if (mode === "reader") await readerMain(rest[0] ?? "reader");
else if (mode === "host") hostMain(rest[0] ?? "reader");
else if (mode === "synthetic") process.exit(await synthetic());
else if (mode === "live") process.exit(await live());
else {
  console.error("usage: bun scripts/diag-dev/router-lab.ts synthetic [--keep] | live");
  process.exit(2);
}
