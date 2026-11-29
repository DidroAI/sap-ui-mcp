/**
 * The shared DIAG router's process (shared.ts), started detached by the
 * first reader that needs it. Its messages go to the router's log file.
 */
import { runRouter } from "./shared.js";

const i = process.argv.indexOf("--started-by");
runRouter(process.env, i >= 0 ? process.argv[i + 1] : undefined).then(
  (code) => process.exit(code),
  (e: unknown) => {
    process.stderr.write(`${new Date().toISOString()} sap-ui-automation DIAG router could not start: ${(e as Error).message}\n`);
    process.exit(1);
  },
);
