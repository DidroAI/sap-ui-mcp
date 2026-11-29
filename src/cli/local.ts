/**
 * What the background processes of this package share: a private state
 * directory per user, lock files, and one JSON line each way over a local
 * socket (a Unix domain socket, a named pipe on Windows). The CLI daemon
 * (daemon.ts) and the shared DIAG router (sapgui-diag/shared.ts) use them.
 * Light on purpose: the DIAG router's process loads this, not the server.
 */
import { chmodSync, closeSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, rmSync, writeSync } from "node:fs";
import { connect } from "node:net";
import { homedir, tmpdir, userInfo } from "node:os";
import { join } from "node:path";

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

/**
 * Runs fn holding a lock file (created with O_EXCL). A lock whose process is
 * gone, or that is older than a minute, is taken over. No file: no lock.
 */
export async function underLock<T>(file: string | undefined, fn: () => Promise<T>, waitMs = 10_000): Promise<T> {
  if (!file) return fn();
  const until = Date.now() + waitMs;
  for (;;) {
    try {
      const fd = openSync(file, "wx", 0o600);
      writeSync(fd, String(process.pid));
      closeSync(fd);
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      let stale = false;
      try {
        // Read and dated through one descriptor: the lock looked at is the lock judged.
        const fd = openSync(file, "r");
        try {
          const pid = Number(readFileSync(fd, "utf8"));
          stale = (pid > 0 && !alive(pid)) || Date.now() - fstatSync(fd).mtimeMs > 60_000;
        } finally {
          closeSync(fd);
        }
      } catch {}
      if (stale) rmSync(file, { force: true });
      else if (Date.now() > until) throw new Error(`${file} is held by another process that is starting.`);
      else await new Promise((r) => setTimeout(r, 25));
    }
  }
  try {
    return await fn();
  } finally {
    rmSync(file, { force: true });
  }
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
