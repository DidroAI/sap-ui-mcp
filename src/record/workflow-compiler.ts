// Source tests use the development dependency. The npm package and Desktop
// bundle carry their own compiler so saves also work offline.
import { createRequire } from "node:module";
import type compiler from "typescript";

const require = createRequire(import.meta.url);
export const ts: typeof compiler = require(import.meta.url.endsWith(".ts") ? "typescript" : "./compiler/typescript.cjs");
