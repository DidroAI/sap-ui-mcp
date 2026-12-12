import { createHash } from "node:crypto";
import { createServer } from "node:net";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";

const hash = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16);

/** The lock's address: one per OS user, because the SAP GUI desktop is one per OS user.
 * SAP_TEST_OPEN_LOCK_SCOPE (tests only) gives another name, so test workers and a live server do not block each other.
 * The scope goes into the same 16-character hash: a macOS socket path must stay under 104 bytes. */
export function desktopOpenLockPath(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, home = userInfo().homedir): string {
  const user = home.toLowerCase();
  const name = `sap-ui-automation-desktop-open-${hash(env.SAP_TEST_OPEN_LOCK_SCOPE ? `${user}\0${env.SAP_TEST_OPEN_LOCK_SCOPE}` : user)}`;
  return platform === "win32" ? `\\\\.\\pipe\\${name}`
    : platform === "linux" ? `\0${name}` : join(tmpdir(), name + ".sock");
}

/** SAP has no opener ID on desktop. Hold the discovery-and-open sequence across MCP processes.
 * Scripting and DIAG describe the same logon with different IDs, so both take the same lock.
 * The Windows named pipe disappears when its process exits, including after a crash. */
export async function lockDesktopOpen(env: NodeJS.ProcessEnv = process.env): Promise<() => Promise<void>> {
  const path = desktopOpenLockPath(env);
  const server = createServer(socket => socket.destroy());
  await new Promise<void>((resolve, reject) => {
    server.once("error", (e: NodeJS.ErrnoException) => reject(new Error(e.code === "EADDRINUSE"
      ? "Another desktop session is opening. Wait for its answer, then try again."
      : `Could not coordinate desktop session creation (${e.code ?? e.message}). List sap_sessions before trying again.`)));
    server.listen({ path, exclusive: true }, resolve);
  });
  return () => new Promise<void>(resolve => server.close(() => resolve()));
}
