// Ship an offline SDK checker without installing TypeScript's CLI or language server.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const entry = require.resolve("typescript");
const lib = dirname(entry);
const out = "dist/record/compiler";
mkdirSync(out, { recursive: true });

// Bun otherwise inlines the build machine's paths. TypeScript locates its
// standard library beside its own CommonJS module on the installed machine.
execFileSync(process.execPath, [
  "build", entry, "--no-bundle", "--target=node", "--format=cjs", "--minify",
  "--define", "__filename=module.filename", "--define", "__dirname=module.path",
  "--banner", "/*! TypeScript compiler minified for SAP UI MCP. See LICENSE.txt and ThirdPartyNoticeText.txt. */",
  "--outfile", join(out, "typescript.cjs"),
], { stdio: "inherit" });

// The worker checks Node workflows. ES library declarations also reference
// the decorator libraries, and @types/node can request newer ES declarations.
for (const name of readdirSync(lib)) {
  if (/^lib\.(es|decorators).*\.d\.ts$/.test(name)) copyFileSync(join(lib, name), join(out, name));
}
for (const name of ["LICENSE.txt", "ThirdPartyNoticeText.txt"]) {
  copyFileSync(join(lib, "..", name), join(out, name));
}
