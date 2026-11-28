import { createHash } from "node:crypto";
import { createServer } from "node:net";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";

/** SAP has no opener ID on desktop. Hold the discovery-and-open sequence across MCP processes.
 * Scripting and DIAG describe the same logon with different IDs, so both take the same lock.
 * The Windows named pipe disappears when its process exits, including after a crash. */
export async function lockDesktopOpen(): Promise<() => Promise<void>> {
  const user = createHash("sha256").update(userInfo().homedir.toLowerCase()).digest("hex").slice(0, 16);
  const name = `sap-ui-automation-desktop-open-${user}`;
  const path = process.platform === "win32" ? `\\\\.\\pipe\\${name}`
    : process.platform === "linux" ? `\0${name}` : join(tmpdir(), name + ".sock");
  const server = createServer(socket => socket.destroy());
  await new Promise<void>((resolve, reject) => {
    server.once("error", (e: NodeJS.ErrnoException) => reject(new Error(e.code === "EADDRINUSE"
      ? "Another desktop session is opening. Wait for its answer, then try again."
      : `Could not coordinate desktop session creation (${e.code ?? e.message}). List sap_sessions before trying again.`)));
    server.listen({ path, exclusive: true }, resolve);
  });
  return () => new Promise<void>(resolve => server.close(() => resolve()));
}
