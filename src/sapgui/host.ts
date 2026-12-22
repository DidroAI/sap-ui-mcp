/**
 * The PowerShell host process (ps/host.ps1): started on first use, kept
 * warm, restarted when it dies. Windows PowerShell 5.1 ships with Windows,
 * so SAP GUI scripting (COM) is reached with nothing to install.
 *
 * The host answers one request at a time, so requests wait in a queue here
 * and one is sent at a time. A request's time limit starts when it is sent,
 * not when it is queued: a slow step does not use up the time of the next.
 */
import { type ChildProcessWithoutNullStreams, execFile, spawn } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Transport } from "./facts.js";

/** An error the host reported, with its code ("NO_SAPGUI", "NOT_FOUND", ...) when it gave one. */
export class HostError extends Error {
  override name = "HostError";
  readonly code: string;
  constructor(message: string) {
    const m = /^([A-Z_]+): ([\s\S]*)$/.exec(message);
    super(m?.[2] ?? message);
    this.code = m?.[1] ?? "";
  }
}

/** A dialog box SAP GUI shows, read with Windows' own calls (ps/boxes.ps1). */
export interface SapGuiBox {
  title: string;
  text: string;
}

/** What ps/boxes.ps1 found: the boxes, and SAP GUI's setting "Notify when a script attaches" (0: off). */
export interface SapGuiBoxes {
  boxes: SapGuiBox[];
  warnOnAttach?: { value: number; where: string } | null;
}

/** SAP GUI did not answer in time. `boxes`: what SAP GUI showed then, when it could be read. */
export class HostTimeout extends Error {
  override name = "HostTimeout";
  constructor(
    message: string,
    readonly boxes?: SapGuiBox[],
  ) {
    super(message);
  }
}

/** Time limit of a request when the caller gives none: reads. */
export const READ_TIMEOUT_MS = 60_000;
/** The longest any request may take: a long-running report started with F8. */
export const MAX_TIMEOUT_MS = 600_000;

interface Job {
  id: number;
  line: string;
  timeoutMs: number;
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
}

export const HOST_SCRIPT = fileURLToPath(new URL("./ps/host.ps1", import.meta.url));
export const BOXES_SCRIPT = fileURLToPath(new URL("./ps/boxes.ps1", import.meta.url));

/** SAP GUI's scripting notice ("Allow scripting access to this connection?", "A script is trying to attach..."). */
const SCRIPT_WORD = /script|skript/i;

/**
 * The answer to a request SAP GUI did not answer in time: what SAP GUI shows then (`found`: undefined when it could
 * not be read), and what to do. A box is named as open, not as the cause: SAP GUI's own popups are dialog boxes too.
 * No screenshot is offered: it would wait on SAP GUI the same way.
 */
export function timeoutText(seconds: number, found: SapGuiBoxes | undefined): string {
  const head = `SAP GUI did not answer within ${seconds} s`;
  if (!found) return `${head} (a step still running, or a dialog box waiting for a person). Ask the user what the SAP GUI window shows, then try again.`;
  const boxes = found.boxes.filter((b) => b.title.trim() || b.text.trim());
  if (!boxes.length) return `${head} and shows no dialog box: a step may still be running. Try again in a while, or ask the user what SAP GUI shows.`;
  const one = (b: SapGuiBox) => `"${b.title.trim()}"${b.text.trim() ? ` (${b.text.trim().replace(/\s+/g, " ").slice(0, 200)})` : ""}`;
  const shown = boxes.length > 1 ? `${boxes.length} dialog boxes: ${boxes.slice(0, 3).map(one).join("; ")}` : `a dialog box ${one(boxes[0] as SapGuiBox)}`;
  const said = `${head}. It shows ${shown}. Ask the user to answer it in SAP GUI, then try again.`;
  if (!boxes.some((b) => SCRIPT_WORD.test(`${b.title} ${b.text}`))) return said;
  // The notice that a script attaches: SAP GUI's option, or a system that forces it on each attach (SAP GUI Scripting Security Guide).
  const notice = `${said} It is SAP GUI's scripting notice; the next call attaches again, and SAP GUI asks once more.`;
  const param = "profile parameter sapgui/user_scripting_force_notification";
  return found.warnOnAttach?.value === 0
    ? `${notice} SAP GUI's options have it off, so the SAP system forces it (${param}): an administrator can turn that off.`
    : `${notice} To stop it, untick "Notify when a script attaches to SAP GUI" in SAP GUI's options; if the SAP system forces it (${param}), only an administrator can turn it off.`;
}

/**
 * The dialog boxes of SAP GUI's processes (or of `pids`), read by a PowerShell of its own with Windows' calls only:
 * the host is stuck in a call to SAP GUI then. Undefined when they cannot be read.
 */
export function sapGuiBoxes(env: Record<string, string | undefined> = process.env, pids?: number[]): Promise<SapGuiBoxes | undefined> {
  const args = ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", BOXES_SCRIPT, ...(pids?.length ? ["-ProcessIds", pids.join(",")] : [])];
  return new Promise((resolve) => {
    try {
      execFile(powershellExe(env), args, { windowsHide: true, timeout: 20_000, env: env as NodeJS.ProcessEnv }, (_err, stdout) => {
        const line = String(stdout ?? "")
          .split(/\r?\n/)
          .find((l) => l.startsWith("{"));
        try {
          const r = JSON.parse(line ?? "") as Partial<SapGuiBoxes>;
          resolve(Array.isArray(r.boxes) ? { boxes: r.boxes, ...(r.warnOnAttach !== undefined ? { warnOnAttach: r.warnOnAttach } : {}) } : undefined);
        } catch {
          resolve(undefined);
        }
      }).stdin?.end();
    } catch {
      resolve(undefined);
    }
  });
}

export interface PsHostOptions {
  /** Reads SAP GUI's dialog boxes after a request ran out of time (tests); `pid` is the stuck host's. Default: sapGuiBoxes. */
  boxes?: (pid: number | undefined) => Promise<SapGuiBoxes | undefined>;
}

/** Windows PowerShell 5.1, by its full path when Windows says where it is. */
export function powershellExe(env: Record<string, string | undefined>): string {
  const root = env.SystemRoot ?? env.windir;
  return root ? join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe") : "powershell.exe";
}

export class PsHost implements Transport {
  private child: ChildProcessWithoutNullStreams | undefined;
  private queue: Job[] = [];
  /** The request the host is working on, and its timer. */
  private current: (Job & { timer: NodeJS.Timeout }) | undefined;
  private next = 1;
  private stderr = "";
  /** A host that ran out of time, let go and killed once SAP GUI's dialog boxes are read. */
  private dying: ChildProcessWithoutNullStreams | undefined;

  /** @param launch another command that speaks the host's protocol (tests). */
  constructor(
    private env: Record<string, string | undefined> = process.env,
    private launch?: { command: string; args: string[] },
    private options: PsHostOptions = {},
  ) {}

  private start(): ChildProcessWithoutNullStreams {
    const { command, args } = this.launch ?? { command: powershellExe(this.env), args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", HOST_SCRIPT] };
    const child = spawn(command, args, {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      env: this.env as NodeJS.ProcessEnv,
    });
    this.stderr = "";
    // Each child has its own buffer, and a child that was replaced or killed is not listened to any more.
    let buffer = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      if (this.child !== child) return;
      buffer += chunk;
      for (let i = buffer.indexOf("\n"); i >= 0; i = buffer.indexOf("\n")) {
        const line = buffer.slice(0, i).trim();
        buffer = buffer.slice(i + 1);
        this.answer(line);
      }
    });
    child.stderr.on("data", (chunk: string) => {
      if (this.child !== child) return;
      this.stderr = (this.stderr + chunk).slice(-2000);
    });
    const gone = (why: string) => {
      if (this.child !== child) return;
      this.child = undefined;
      const detail = this.stderr.trim().split(/\r?\n/).slice(0, 3).join(" ");
      // The request in flight is lost with the process; the ones still waiting go to a new process.
      this.finish((job) => job.reject(new Error(`The SAP GUI host (PowerShell) stopped: ${why}${detail ? `. ${detail}` : ""}`)));
    };
    child.on("error", (e) => gone(e.message));
    child.on("exit", (code) => gone(`exit code ${code}`));
    child.stdin.on("error", () => {});
    return child;
  }

  private answer(line: string): void {
    if (!line.startsWith("{")) return;
    let msg: { id?: number; ok?: boolean; result?: unknown; error?: string };
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    // Only the request in flight can be answered: anything else is late or stray.
    if (!this.current || msg.id !== this.current.id) return;
    this.finish((job) => (msg.ok ? job.resolve(msg.result) : job.reject(new HostError(msg.error ?? "the host gave no reason"))));
  }

  /** Ends the request in flight, then sends the next one. */
  private finish(settle: (job: Job) => void): void {
    const job = this.current;
    this.current = undefined;
    if (job) {
      clearTimeout(job.timer);
      settle(job);
    }
    this.pump();
  }

  /** Sends the next waiting request, if the host is free. */
  private pump(): void {
    if (this.current) return;
    const job = this.queue.shift();
    if (!job) {
      this.idle(true);
      return;
    }
    let child: ChildProcessWithoutNullStreams;
    try {
      child = this.child ??= this.start();
    } catch (e) {
      job.reject(new Error(`Could not start Windows PowerShell for SAP GUI: ${(e as Error).message}`));
      this.pump();
      return;
    }
    // The clock starts now, when the request goes to the host.
    const timer = setTimeout(() => {
      if (this.current?.id !== job.id) return;
      // A stuck call blocks the host: it is let go (what it still writes is ignored), SAP GUI's dialog boxes are read,
      // then it is stopped and the next request starts a new one. Nothing is sent meanwhile: the request stays current.
      this.child = undefined;
      this.dying = child;
      const read = this.options.boxes ?? (() => sapGuiBoxes(this.env));
      void read(child.pid)
        .catch(() => undefined)
        .then((found) => {
          child.kill();
          if (this.dying === child) this.dying = undefined;
          // Closed or aborted meanwhile: that already settled it.
          if (this.current?.id !== job.id) return;
          this.finish((j) => j.reject(new HostTimeout(timeoutText(Math.round(job.timeoutMs / 1000), found), found?.boxes)));
        });
    }, job.timeoutMs);
    this.current = { ...job, timer };
    this.idle(false);
    child.stdin.write(job.line);
  }

  abort(e: Error): void {
    const c = this.current;
    if (!c) return;
    const child = this.child;
    this.child = undefined;
    child?.kill();
    this.finish((j) => j.reject(e));
  }

  /** An idle host does not keep the server's process alive. */
  private idle(yes: boolean): void {
    const c = this.child;
    if (!c) return;
    for (const h of [c, c.stdin, c.stdout, c.stderr] as { ref?: () => void; unref?: () => void }[]) (yes ? h.unref : h.ref)?.call(h);
  }

  request<T>(op: string, params: Record<string, unknown> = {}, timeoutMs = READ_TIMEOUT_MS): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const id = this.next++;
      const limit = Math.min(Math.max(1, timeoutMs), MAX_TIMEOUT_MS);
      this.queue.push({ id, line: `${JSON.stringify({ id, op, ...params })}\n`, timeoutMs: limit, resolve: resolve as (v: unknown) => void, reject });
      this.pump();
    });
  }

  /**
   * Ends stdin, so a free host exits by itself. A host stuck in a COM call
   * never reads it: it is killed after `graceMs`. Resolves when it is gone.
   */
  close(graceMs = 1000): Promise<void> {
    this.dying?.kill();
    this.dying = undefined;
    const c = this.child;
    this.child = undefined;
    const closed = new Error("The SAP GUI host was closed.");
    const waiting = this.queue.splice(0);
    const job = this.current;
    this.current = undefined;
    if (job) {
      clearTimeout(job.timer);
      job.reject(closed);
    }
    for (const w of waiting) w.reject(closed);
    if (!c || c.exitCode !== null || c.signalCode !== null) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        c.kill();
        resolve();
      }, graceMs);
      c.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
      c.stdin.end();
    });
  }
}

/** What Windows lets PowerShell do on this machine, read without the host script (which a policy may block). */
export interface PowershellPolicy {
  /** "FullLanguage", "ConstrainedLanguage", "RestrictedLanguage", "NoLanguage"; "" when PowerShell did not answer. */
  languageMode: string;
  /** The AppLocker service (AppIDSvc) is running. */
  appLocker: boolean;
  /** Why PowerShell could not be asked, when it could not. */
  error?: string;
}

const POLICY_COMMAND = "$m = $ExecutionContext.SessionState.LanguageMode; $s = Get-Service -Name AppIDSvc -ErrorAction SilentlyContinue; \"sap-ui-automation|$m|$($s.Status)\"";

/** Reads the policy line PowerShell printed. */
export function parsePolicy(stdout: string, error?: string): PowershellPolicy {
  const m = /sap-ui-automation\|([A-Za-z]*)\|([A-Za-z]*)/.exec(stdout);
  if (!m) return { languageMode: "", appLocker: false, error: error || stdout.trim().split(/\r?\n/)[0] || "PowerShell gave no answer" };
  return { languageMode: m[1] ?? "", appLocker: /^running$/i.test(m[2] ?? "") };
}

/**
 * Asks PowerShell for its language mode with a one-line command: that works
 * in Constrained Language Mode, where the host script does not.
 */
export function powershellPolicy(env: Record<string, string | undefined> = process.env): Promise<PowershellPolicy> {
  return new Promise((resolve) => {
    execFile(powershellExe(env), ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", POLICY_COMMAND], { windowsHide: true, timeout: 20_000, env: env as NodeJS.ProcessEnv }, (err, stdout, stderr) =>
      resolve(parsePolicy(String(stdout ?? ""), err ? `${err.message.split(/\r?\n/)[0]} ${String(stderr ?? "").trim().split(/\r?\n/)[0] ?? ""}`.trim() : undefined)),
    );
  });
}
