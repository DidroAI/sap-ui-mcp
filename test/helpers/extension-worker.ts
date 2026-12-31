/**
 * The extension's service worker as text: extension/background.js and the files of extension/worker/.
 * Tests that run one function with stand-ins find it here, whichever file it is in.
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const EXTENSION = resolve(import.meta.dir, "../../extension");

/** The worker's own files, background.js last. */
export const workerFiles = (ext = EXTENSION): string[] => [...readdirSync(join(ext, "worker")).sort().map((f) => `worker/${f}`), "background.js"];

/** All of the worker's code as one script: the files one after the other, without `import` and `export`. */
export function workerSource(ext = EXTENSION): string {
  return workerFiles(ext)
    .map((f) => readFileSync(join(ext, f), "utf8").replace(/^import [^;]*;\n/gm, "").replace(/^export /gm, ""))
    .join("\n");
}

/** Changes one place of the worker in a test's copy of the extension: `from` must be in it exactly once. */
export function swapInWorker(ext: string, from: string, to: string): void {
  const found = workerFiles(ext).filter((f) => readFileSync(join(ext, f), "utf8").includes(from));
  const text = found.length === 1 ? readFileSync(join(ext, found[0]!), "utf8") : "";
  if (text.split(from).length !== 2) throw new Error(`the extension's worker does not have "${from}" once any more: change this test's copy to match`);
  writeFileSync(join(ext, found[0]!), text.replace(from, () => to));
}
