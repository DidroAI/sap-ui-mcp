// Preloaded by bun test (bunfig.toml [test] preload) in every worker, before any test file.
// Removes the shell's SAP_* settings, except those that configure the test run (test/env-scrub.ts);
// a test that needs one sets it and restores it.
import { keepsSapVar } from "./env-scrub.js";

const env = { ...process.env };
for (const key of Object.keys(env)) {
  if (!keepsSapVar(key, env)) delete process.env[key];
}
