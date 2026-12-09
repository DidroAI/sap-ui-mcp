/**
 * Temp dirs for a test file, removed after its tests. Call `tempDirs()` at
 * the top level of the file (it registers an `afterAll`), then
 * `await tmp("prefix-")` or `tmp.sync("prefix-")` where a test needs one;
 * `tmp.track(dir)` adds a dir made elsewhere.
 */
import { afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface TempDirs {
  (prefix: string): Promise<string>;
  sync(prefix: string): string;
  track(dir: string): string;
}

export function tempDirs(): TempDirs {
  const made: string[] = [];
  afterAll(() => {
    for (const dir of made.splice(0)) {
      // Best effort: a file still held open (Windows) must not fail the run.
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      } catch {}
    }
  });
  const track = (dir: string) => (made.push(dir), dir);
  return Object.assign(async (prefix: string) => track(await mkdtemp(join(tmpdir(), prefix))), {
    sync: (prefix: string) => track(mkdtempSync(join(tmpdir(), prefix))),
    track,
  });
}
