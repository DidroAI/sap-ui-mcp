/**
 * `sap-ui-automation test --debug` (SAP-48): a test run step by step, by a person in a terminal, or by an agent one
 * call at a time (`test --step <id>`), the run waiting in the background between calls.
 *
 * Before each action a test sends, the run pauses on the step (its SDK line), what the guard would decide for it now,
 * and the screen: next runs it, skip leaves it out, go runs the rest without pausing, stop ends the run. An action or a
 * check that fails pauses too: retry, skip (go on as if it passed), stop. The action still goes through the guard when it
 * runs (sdk/session.ts perform): the line said before is advice, the guard decides at the act. Once the test may have
 * written, skip and retry are refused: the steps after a skipped one would run on a screen the test did not mean, and a
 * retry could send that write again. While the run waits, the agent CLI (`look`, `act`) reaches the same session.
 *
 * A pause masks what SAP_MASK_FIELDS lists. A debug run has no retries, no timeout, no lock and no receipt.
 */
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { NormalizedAction } from "../core/action.js";
import { homeOkcode } from "../core/action.js";
import { commandFieldRefusal, decide, policyOn, preparedStep, stayRefusal } from "../core/guard.js";
import { masker } from "../core/mask.js";
import type { Env } from "../cli/local.js";
import { codeOf } from "../sdk/code.js";
import type { DebugHook, Sap } from "../sdk/session.js";

export type Choice = "next" | "skip" | "go" | "stop" | "retry";
const BEFORE: Choice[] = ["next", "skip", "go", "stop"];
const FAILED: Choice[] = ["retry", "skip", "stop"];
const LETTERS: Record<string, Choice> = { n: "next", s: "skip", g: "go", q: "stop", r: "retry" };

/** One pause: what to show, and the choices it takes. */
export interface Pause {
  kind: "before" | "failed";
  text: string;
  choices: Choice[];
  /** The choice given before was refused: why. */
  refused?: string;
}

/** Asks for a choice at a pause: answers what the person typed or the agent sent. */
export type Ask = (p: Pause) => Promise<string>;

/** The run was stopped at a pause: what the test gets from its next action. */
export class DebugStopped extends Error {
  override name = "DebugStopped";
}

const list = (cs: Choice[]) => (cs.length > 1 ? `${cs.slice(0, -1).join(", ")} or ${cs.at(-1)}` : (cs[0] ?? ""));
/** A refusal's first sentence: what it is; what an agent does about it is for sap_act's answer. */
const firstSentence = (t: string) => /^.*?[.!?](?=\s|$)/s.exec(t)?.[0].replace(/[.!?]$/, "") ?? t;

/**
 * What the guard would decide for `action` on the session now, read as sap_act and the SDK judge it (normalised,
 * assessed, decided); nothing is sent. The guard decides again when the step runs.
 */
async function verdict(sap: Sap, action: NormalizedAction): Promise<string> {
  try {
    const field = commandFieldRefusal(action);
    if (field) return `refused: ${field}`;
    const { driver, info } = await sap.registry.session(sap.sessionId);
    const policy = policyOn(sap.policy, info);
    const a = homeOkcode(action, info, await driver.look({ compact: true }));
    const stay = stayRefusal(sap.policy, info, a);
    if (stay) return `refused: ${stay}`;
    const assessment = await driver.assess(a, { writes: policy.write });
    const v = decide(policy, a, assessment);
    if (!v.run) {
      const prepared = preparedStep(policy, a, assessment);
      return `refused: ${firstSentence(v.refused)}${prepared ? `; PREPARED: the person does it: ${prepared}` : ""}`;
    }
    return assessment.risk === "commit" || assessment.changesDraft ? `runs, and may write: ${assessment.reason}` : `runs (${assessment.risk})`;
  } catch (e) {
    return `not judged now: ${(e as Error).message}`;
  }
}

/** One debug run: every test's session gets a hook (`hook`); the run's state (go, stopped) spans its tests. */
export class DebugRun {
  /** go was chosen: no more pauses before steps, still at a failure. */
  go = false;
  /** stop was chosen: nothing more is sent, the tests after are not run. */
  stopped = false;
  /** Steps left out with skip. */
  skipped = 0;

  constructor(private readonly ask: Ask) {}

  /** The hook of one test's session; `title` names the test in each pause. */
  hook(title: string): DebugHook {
    let n = 0;
    const stop = (step: number): never => {
      this.stopped = true;
      throw new DebugStopped(`stopped in debug before step ${step}`);
    };
    return {
      act: async (sap, action, send) => {
        const step = ++n;
        const m = masker();
        const code = m.maskCode(codeOf(action));
        if (this.stopped) stop(step);
        if (!this.go) {
          const c = await this.pause(sap, "before", `PAUSED before step ${step} of ${title}:\n  ${code}\nguard: ${m.text(await verdict(sap, action))}`);
          if (c === "stop") stop(step);
          if (c === "skip") return (this.skipped++, `skipped in debug: ${code}`);
          if (c === "go") this.go = true;
        }
        for (;;) {
          try {
            return await send();
          } catch (e) {
            if (e instanceof DebugStopped || this.stopped) throw e;
            const prepared = (e as { prepared?: unknown }).prepared;
            const message = m.text((e as Error).message);
            const said = typeof prepared === "string" ? `${firstSentence(message)}\nPREPARED: the person does it: ${prepared}; skip then goes on with the steps after it.` : message;
            const c = await this.pause(sap, "failed", `FAILED at step ${step} of ${title}:\n  ${code}\nerror: ${said}`);
            if (c === "retry") continue;
            if (c === "skip") return (this.skipped++, `skipped in debug after it failed: ${code}`);
            this.stopped = true;
            throw e;
          }
        }
      },
      check: async (sap, again) => {
        for (;;) {
          try {
            return await again();
          } catch (e) {
            if (this.stopped || (e as Error).name !== "ExpectError") throw e;
            const c = await this.pause(sap, "failed", `FAILED check after step ${n} of ${title}:\n  ${masker().text((e as Error).message)}`);
            if (c === "retry") continue;
            if (c === "skip") return void this.skipped++;
            this.stopped = true;
            throw e;
          }
        }
      },
    };
  }

  /** Shows the pause with the screen and asks until a choice it takes is given. Skip and retry are not offered once the test may have written. */
  private async pause(sap: Sap, kind: Pause["kind"], head: string): Promise<Choice> {
    const wrote = sap.mayHaveWritten;
    const all = kind === "before" ? BEFORE : FAILED;
    const choices = all.filter((c) => !(wrote && (c === "skip" || c === "retry")));
    const screen = await sap.look().then(
      (v) => masker().text(v),
      (e: unknown) => `(the screen could not be read: ${masker().text((e as Error).message)})`,
    );
    const text = `${head}\n${screen}`;
    let refused: string | undefined;
    for (;;) {
      const raw = (await this.ask({ kind, text, choices, ...(refused ? { refused } : {}) })).trim().toLowerCase();
      const c: Choice | undefined = raw === "" ? (kind === "before" ? "next" : "stop") : (LETTERS[raw] ?? (all.includes(raw as Choice) || BEFORE.includes(raw as Choice) ? (raw as Choice) : undefined));
      if (c && choices.includes(c)) return c;
      refused =
        c && wrote && all.includes(c)
          ? `${c}: not after a step that may have written (${wrote}): ${c === "skip" ? "the steps after it would run on a screen the test did not mean" : "it could send that write again"}.`
          : `"${raw}" is not a choice here: ${list(choices)}.`;
    }
  }
}

/** What a person types at a pause in a terminal. */
export const promptLine = (p: Pause): string =>
  p.kind === "before" ? `${["[Enter] next", p.choices.includes("skip") ? "[s] skip" : "", "[g] go", "[q] stop"].filter(Boolean).join("  ")} > ` : `${[p.choices.includes("retry") ? "[r] retry" : "", p.choices.includes("skip") ? "[s] skip" : "", "[q] stop (Enter)"].filter(Boolean).join("  ")} > `;

/** In a terminal: each pause printed, the answer read from stdin (`prompt`, default a line of stdin). End of input or Ctrl+C: stop. */
export function terminalAsk(print: (l: string) => void, prompt?: (q: string) => Promise<string>): { ask: Ask; close(): void } {
  let rl: ReturnType<typeof createInterface> | undefined;
  let closed = false;
  // Lines typed ahead (or piped) wait for their pause.
  const typed: string[] = [];
  let waiting: ((answer: string) => void) | undefined;
  const read =
    prompt ??
    ((q: string) =>
      new Promise<string>((resolve) => {
        if (!rl) {
          rl = createInterface({ input: process.stdin, terminal: false });
          rl.on("line", (l) => (waiting ? (waiting(l), (waiting = undefined)) : typed.push(l)));
          rl.on("close", () => ((closed = true), waiting?.("q"), (waiting = undefined)));
        }
        process.stdout.write(q);
        if (typed.length) return resolve(typed.shift() as string);
        if (closed) return resolve("q");
        waiting = resolve;
      }));
  return {
    ask: async (p) => {
      print(p.refused ?? p.text);
      return read(promptLine(p));
    },
    close: () => rl?.close(),
  };
}

// ---- the agent's way: the run in the background, one step per call -------------------------------------------------

/** The CLI's local plumbing (state folder, one JSON line over a socket), loaded when a run goes to the background. */
const local = () => import("../cli/local.js");

/** Where a debug run listens, and its files: a private state folder per user (cli/local.ts). */
export async function debugAddress(env: Env, id: string, platform: NodeJS.Platform = process.platform) {
  const { stateDir, userTag } = await local();
  const dir = stateDir(env, platform);
  return {
    path: platform === "win32" ? `\\\\.\\pipe\\sap-gui-debug-${userTag()}-${id}` : join(dir, `debug-${id}.sock`),
    tokenFile: join(dir, `debug-${id}.token`),
    logFile: join(dir, `debug-${id}.log`),
  };
}

type Request = { token: string; op: "wait" } | { token: string; op: "step"; choice?: string };
interface Response {
  ok: boolean;
  text: string;
  /** The choice was refused: the same pause stands. */
  refused?: boolean;
  /** The run is over: its exit code. */
  ended?: number;
}

/** What the agent calls next, at a pause. */
const goOn = (id: string, p: Pause) => `Go on: sap-ui-automation test --step ${id} ${p.choices.join("|")}`;

/** SAP_CLI_IDLE minutes (default 30) without a call: the run is stopped. */
function idleMs(env: Env): number {
  const n = Number(env.SAP_CLI_IDLE);
  return (Number.isFinite(n) && n > 0 ? n : 30) * 60_000;
}

/**
 * The run's side: listens for the agent's calls, answers each with the next pause or the end. `end` answers the
 * calls still waiting, then stops listening.
 */
export async function debugHost(id: string, env: Env): Promise<{ ask: Ask; end(text: string, code: number): Promise<void> }> {
  const address = await debugAddress(env, id);
  const token = randomBytes(24).toString("hex");
  let current: { p: Pause; answer: (choice: string) => void } | undefined;
  const waiting: ((r: Response) => void)[] = [];
  let ended: Response | undefined;
  let idle: ReturnType<typeof setTimeout> | undefined;
  const sockets = new Set<Socket>();
  const answerOf = (p: Pause): Response => ({ ok: true, text: [p.refused, p.text, goOn(id, p)].filter(Boolean).join("\n"), ...(p.refused ? { refused: true } : {}) });
  const flush = (r: Response) => {
    for (const w of waiting.splice(0)) w(r);
  };
  const arm = () => {
    if (idle) clearTimeout(idle);
    idle = setTimeout(() => {
      const c = current;
      current = undefined;
      c?.answer("stop");
    }, idleMs(env));
    idle.unref?.();
  };
  const handle = (req: Request): Promise<Response> | Response => {
    if (req?.token !== token) return { ok: false, text: "Wrong debug token." };
    arm();
    if (req.op === "wait" || !current) return current ? answerOf(current.p) : (ended ?? new Promise((r) => waiting.push(r)));
    const c = current;
    current = undefined;
    const next = new Promise<Response>((r) => waiting.push(r));
    c.answer(req.choice ?? "");
    return next;
  };
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {});
    socket.setEncoding("utf8");
    let buf = "";
    socket.on("data", (chunk: string) => {
      buf += chunk;
      const nl = buf.indexOf("\n");
      if (nl < 0) return;
      let req: Request;
      try {
        req = JSON.parse(buf.slice(0, nl)) as Request;
      } catch {
        return void socket.end(`${JSON.stringify({ ok: false, text: "Not JSON." })}\n`);
      }
      void Promise.resolve(handle(req)).then((r) => socket.end(`${JSON.stringify(r)}\n`));
    });
  });
  await new Promise<void>((ok, ko) => {
    server.once("error", ko);
    server.listen(address.path, () => (server.off("error", ko), ok()));
  });
  const tmp = `${address.tokenFile}.${process.pid}.tmp`;
  writeFileSync(tmp, token, { mode: 0o600 });
  renameSync(tmp, address.tokenFile);
  arm();
  return {
    ask: (p) =>
      new Promise((answer) => {
        current = { p, answer };
        flush(answerOf(p));
        // The idle time counts from the pause, or from the last call.
        arm();
      }),
    end: async (text, code) => {
      if (idle) clearTimeout(idle);
      ended = { ok: true, text, ended: code };
      flush(ended);
      rmSync(address.tokenFile, { force: true });
      // The log matters only when the run did not end this way (Windows keeps a file this process writes to: left then).
      try {
        rmSync(address.logFile, { force: true });
      } catch {}
      // The answers already written go out before the sockets close.
      await new Promise<void>((r) => server.close(() => r()));
      for (const s of sockets) s.destroy();
    },
  };
}

/** The agent's side of one call: the answer to `req`, or undefined when no run has this id. */
async function call(env: Env, id: string, req: Omit<Request, "token">): Promise<Response | undefined> {
  const address = await debugAddress(env, id);
  const { DaemonUnreachable, readTokenFile, sendLine } = await local();
  const token = readTokenFile(address.tokenFile);
  if (!token) return undefined;
  try {
    return await sendLine<Request, Response>(address.path, { ...req, token } as Request, "The debug run");
  } catch (e) {
    if (!(e instanceof DaemonUnreachable)) throw e;
    // A run that died left its token: nobody answers on it.
    rmSync(address.tokenFile, { force: true });
    return undefined;
  }
}

const noRun = (id: string) => `No debug run ${id}: it ended, or it never started. Start one with sap-ui-automation test --debug <file>.`;

/** `test --step <id> [choice]`: one step of a waiting run; prints its next pause or its end. */
export async function stepCommand(env: Env, id: string, choice: string | undefined, print: (l: string) => void): Promise<number> {
  const r = await call(env, id, { op: "step", ...(choice !== undefined ? { choice } : {}) });
  if (!r) return print(noRun(id)), 1;
  print(r.text);
  return r.ended ?? (r.ok && !r.refused ? 0 : 1);
}

/** Starts the run in the background: this CLI again, `test --debug-host <id> ...`, detached, its output to a log. */
export async function spawnHost(env: Env, cwd: string, id: string, argv: string[]): Promise<void> {
  const entry = process.argv[1];
  if (!entry) throw new Error("Cannot tell how this CLI was started: run sap-ui-automation test --debug from a shell.");
  const log = openSync((await debugAddress(env, id)).logFile, "a", 0o600);
  try {
    spawn(process.execPath, [...process.execArgv, entry, "test", "--debug-host", id, ...argv], { cwd, env: env as NodeJS.ProcessEnv, detached: true, stdio: ["ignore", log, log], windowsHide: true }).unref();
  } finally {
    closeSync(log);
  }
}

/**
 * `test --debug` without a terminal: starts the run in the background and prints its first pause, with the call that
 * goes on. `start` starts it (default spawnHost; tests start it in this process).
 */
export async function startCommand(env: Env, argv: string[], print: (l: string) => void, start: (id: string, argv: string[]) => void | Promise<void>, waitMs = 60_000): Promise<number> {
  const id = randomBytes(3).toString("hex");
  await start(id, argv);
  const until = Date.now() + waitMs;
  for (;;) {
    const r = await call(env, id, { op: "wait" });
    if (r) {
      print(r.text);
      return r.ended ?? 0;
    }
    if (Date.now() > until) {
      const log = (await debugAddress(env, id)).logFile;
      let tail = "";
      try {
        tail = readFileSync(log, "utf8").trim().split("\n").slice(-5).join("\n");
      } catch {}
      return print(`The debug run did not start within ${Math.round(waitMs / 1000)} s. Its log: ${log}${tail ? `\n${tail}` : ""}`), 1;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
}
