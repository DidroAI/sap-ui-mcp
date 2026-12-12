/**
 * What the background processes of this package share: a private state
 * directory per user, lock files, and one JSON line each way over a local
 * socket (a Unix domain socket, a named pipe on Windows). The CLI daemon
 * (daemon.ts) and the shared DIAG router (sapgui-diag/shared.ts) use them.
 * Light on purpose: the DIAG router's process loads this, not the server.
 */
import { type BigIntStats, chmodSync, closeSync, fstatSync, futimesSync, lstatSync, mkdirSync, openSync, readFileSync, rmSync, writeSync } from "node:fs";
import { connect } from "node:net";
import { homedir, tmpdir, userInfo } from "node:os";
import { dirname, join } from "node:path";

export type Env = Record<string, string | undefined>;

/** The user's name, as a file name part. */
export function userTag(): string {
  try {
    return userInfo().username.replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 32) || "user";
  } catch {
    return "user";
  }
}

/** A directory only this user can use (Unix: refused when someone else owns it or it is a link). */
export function privateDir(dir: string, platform: NodeJS.Platform): string {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (platform !== "win32") {
    const st = lstatSync(dir);
    const uid = process.getuid?.();
    if (!st.isDirectory() || (uid !== undefined && st.uid !== uid)) throw new Error(`${dir} is not a directory of this user: sap-ui-automation will not use it.`);
    if ((st.mode & 0o077) !== 0) chmodSync(dir, 0o700);
  }
  return dir;
}

/**
 * The state directory: SAP_CLI_STATE_DIR when set (tests), else under
 * XDG_RUNTIME_DIR or the temp directory (Unix), or LOCALAPPDATA (Windows).
 */
export function stateDir(env: Env, platform: NodeJS.Platform = process.platform): string {
  const base =
    env.SAP_CLI_STATE_DIR ??
    (platform === "win32"
      ? join(env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), "sap-ui-automation", "daemons")
      : join(env.XDG_RUNTIME_DIR ?? tmpdir(), `sap-gui-${process.getuid?.() ?? userTag()}`));
  return privateDir(base, platform);
}

/** Is this process alive? */
export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

export interface LockOptions {
  /** How long to wait for the lock (default 10 s). */
  waitMs?: number;
  /** A lock not touched for this long has no holder any more (default 5 s). */
  staleMs?: number;
}

/**
 * Runs fn holding a lock file. No file: no lock.
 * - The file is created with O_EXCL and mode 0600, and never opened by name again.
 * - Its holder touches it through its own descriptor while fn runs, so a lock
 *   not touched for staleMs belongs to a process that is gone, and is taken over.
 *   Judged so on two looks one poll apart: a holder stalled with the waiter
 *   (same process, machine asleep) touches it in between.
 * - A stale lock is removed under a second O_EXCL file, and only when it is
 *   still the very file judged, so two waiters never both take it.
 * - At the end the holder removes the file only when it is still its own.
 */
export async function underLock<T>(file: string | undefined, fn: () => Promise<T>, o: LockOptions = {}): Promise<T> {
  if (!file) return fn();
  const { waitMs = 10_000, staleMs = 5_000 } = o;
  const until = Date.now() + waitMs;
  const judged: Judged = {};
  let fd: number | undefined;
  while (fd === undefined) {
    try {
      fd = openSync(file, "wx", 0o600);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      // Windows: a lock being removed cannot be created again until the last handle on it is closed.
      if (code !== "EEXIST" && !(process.platform === "win32" && (code === "EPERM" || code === "EACCES"))) throw e;
      if (takeStale(file, staleMs, judged)) continue;
      if (Date.now() > until)
        throw new Error(code === "EEXIST" ? `${file} is held by another sap-ui-automation process that is starting. Try again in a few seconds.` : `Cannot create the lock ${file} (${code}): check that this user can write to ${dirname(file)}.`);
      await new Promise((r) => setTimeout(r, 25));
    }
  }
  const held = fd;
  writeSync(held, String(process.pid));
  const touch = setInterval(() => {
    try {
      const now = new Date();
      futimesSync(held, now, now);
    } catch {}
  }, Math.max(10, Math.floor(staleMs / 5)));
  touch.unref();
  try {
    return await fn();
  } finally {
    clearInterval(touch);
    let mine: BigIntStats | undefined;
    try {
      mine = fstatSync(held, { bigint: true });
    } catch {}
    closeSync(held);
    const now = look(file);
    if (mine && now && now.ino === mine.ino && now.dev === mine.dev) rmSync(file, { force: true });
  }
}

/** The file itself, not what a link points to; undefined when it is gone or cannot be looked at now. */
function look(file: string): BigIntStats | undefined {
  try {
    return lstatSync(file, { bigint: true, throwIfNoEntry: false });
  } catch {
    return undefined;
  }
}

const untouchedFor = (s: BigIntStats, ms: number) => Date.now() - Number(s.mtimeMs) > ms;

/** The lock file found untouched at the previous poll, if it was. */
interface Judged {
  last?: { ino: bigint; mtimeNs: bigint } | undefined;
}

/**
 * Removes the lock when nobody touched it for staleMs, at this poll and the
 * previous one: the same file, with the same mtime. Judged again under
 * `<file>.break` (O_EXCL): two waiters that both saw it stale cannot both
 * remove it, and a lock another waiter took meanwhile is not the one judged.
 * True: the lock is gone, try to create it now.
 */
function takeStale(file: string, staleMs: number, judged: Judged): boolean {
  let seen: BigIntStats | undefined;
  try {
    seen = lstatSync(file, { bigint: true, throwIfNoEntry: false });
  } catch {
    return false;
  }
  if (!seen) return true;
  if (!seen.isFile()) throw new Error(`${file} is not a lock file: remove it, then try again.`);
  const before = judged.last;
  judged.last = untouchedFor(seen, staleMs) ? { ino: seen.ino, mtimeNs: seen.mtimeNs } : undefined;
  // One look is not enough: after a stall the waiter's poll can run before the holder's overdue touch.
  if (!judged.last || before?.ino !== seen.ino || before.mtimeNs !== seen.mtimeNs) return false;
  const breaker = `${file}.break`;
  let fd: number;
  try {
    fd = openSync(breaker, "wx", 0o600);
  } catch {
    // Another waiter is taking it. One that died doing so left its file, which goes once it is as old.
    const left = look(breaker);
    if (left && untouchedFor(left, staleMs)) rmSync(breaker, { force: true });
    return false;
  }
  try {
    const now = look(file);
    if (now && now.ino === seen.ino && now.mtimeNs === seen.mtimeNs) rmSync(file, { force: true });
  } finally {
    closeSync(fd);
    rmSync(breaker, { force: true });
  }
  return true;
}

/** Does something answer on this socket or pipe? */
export function answers(path: string): Promise<boolean> {
  return new Promise((r) => {
    const s = connect(path);
    s.once("connect", () => (s.destroy(), r(true)));
    s.once("error", () => r(false));
  });
}

/** Nothing listens on the socket. */
export class DaemonUnreachable extends Error {}

/** Sends one JSON line and reads the one line answered. Rejects with DaemonUnreachable when nothing listens. `who` names the process in errors. */
export function sendLine<Req, Res>(path: string, req: Req, who = "The sap-ui-automation daemon"): Promise<Res> {
  return new Promise((resolveIt, reject) => {
    const s = connect(path);
    let buf = "";
    let connected = false;
    s.setEncoding("utf8");
    s.once("connect", () => {
      connected = true;
      s.write(`${JSON.stringify(req)}\n`);
    });
    s.on("data", (c: string) => (buf += c));
    s.once("error", (e: NodeJS.ErrnoException) => {
      if (!connected) reject(new DaemonUnreachable(e.code ?? e.message));
      else reject(new Error(`${who} broke off the call (${e.message}).`));
    });
    s.once("close", () => {
      if (!connected) return;
      const line = buf.split("\n")[0] ?? "";
      if (!line) return reject(new Error(`${who} closed without answering (it may have been stopped during the call).`));
      try {
        resolveIt(JSON.parse(line) as Res);
      } catch {
        reject(new Error(`${who} answered something that is not JSON.`));
      }
    });
  });
}

/** The token in a token file, or undefined. */
export function readTokenFile(file: string): string | undefined {
  try {
    return readFileSync(file, "utf8").trim() || undefined;
  } catch {
    return undefined;
  }
}
