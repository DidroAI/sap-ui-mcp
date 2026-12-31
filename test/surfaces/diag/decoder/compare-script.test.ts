import { afterEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const script = join(import.meta.dir, "../../../..", "scripts", "diag-dev", "compare.ts");
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

test("diag-dev compare: the temporary base folder goes when the base ref does not exist", () => {
  const dir = mkdtempSync(join(tmpdir(), "sap-compare-"));
  dirs.push(dir);
  const tmp = join(dir, "tmp");
  mkdirSync(tmp);
  const capture = join(dir, "empty.bin");
  writeFileSync(capture, Buffer.alloc(0));
  const r = spawnSync(process.execPath, [script, capture, "--steps", "no-such-ref-for-this-test"], { encoding: "utf8", cwd: join(import.meta.dir, "../../../.."), env: { ...process.env, TMPDIR: tmp, TMP: tmp, TEMP: tmp } });
  expect(r.status).not.toBe(0);
  expect(readdirSync(tmp)).toEqual([]);
}, 30_000); // a bun process that starts git: seconds to start when every core is busy
