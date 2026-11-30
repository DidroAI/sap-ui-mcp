/**
 * The shared DIAG router's process (shared.ts), started detached by the
 * first reader that needs it. Its messages go to the router's log file.
 *
 * With --detach it only starts the router (this file again, detached) and
 * exits, so that the router has no parent left. A client that ends its
 * server's whole process tree (`taskkill /T`, the tree-kill package) walks
 * parent pids: through a living parent it would end the router, and every
 * SAP GUI logon through it, with the server.
 */
import { spawn } from "node:child_process";

const args = process.argv.slice(2);
if (args[0] === "--detach") {
  const child = spawn(process.execPath, [process.argv[1] as string, ...args.slice(1)], { detached: true, stdio: ["ignore", "inherit", "inherit"], windowsHide: true });
  child.once("spawn", () => {
    child.unref();
    process.exit(0);
  });
  child.once("error", (e) => {
    process.stderr.write(`${new Date().toISOString()} sap-ui-automation DIAG router could not start: ${e.message}\n`);
    process.exit(1);
  });
} else {
  const i = args.indexOf("--started-by");
  import("./shared.js")
    .then(({ runRouter }) => runRouter(process.env, i >= 0 ? args[i + 1] : undefined))
    .then(
      (code) => process.exit(code),
      (e: unknown) => {
        process.stderr.write(`${new Date().toISOString()} sap-ui-automation DIAG router could not start: ${(e as Error).message}\n`);
        process.exit(1);
      },
    );
}
