import { afterEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const script = join(import.meta.dir, "../..", "scripts", "pack-extension.mjs");
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const pack = (...args: string[]) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });

test("pack-extension: a flag without its value stops it, and no zip is written", () => {
  const dir = mkdtempSync(join(tmpdir(), "sap-pack-"));
  dirs.push(dir);
  const out = join(dir, "x.zip");
  for (const args of [["--out", out, "--key"], ["--key", "--out", out], ["--out", out, "--bogus"]]) {
    const r = pack(...args);
    expect([args, r.status]).toEqual([args, 2]);
    expect(r.stderr).toContain("Usage:");
    expect(existsSync(out)).toBe(false);
  }
  const ok = pack(`--out=${out}`);
  expect(ok.status).toBe(0);
  expect(existsSync(out)).toBe(true);
}, 30_000); // four bun processes, each up to 3 s to start when every core is busy
