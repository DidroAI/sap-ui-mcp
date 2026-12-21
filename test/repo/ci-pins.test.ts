/**
 * Pins CI depends on that no tool keeps in step: dependabot does not update a setup-bun
 * `bun-version:` input or the npm the publishing job installs, and bun rewrites test/timings.json
 * only when someone asks it to.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "../..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

describe("CI pins", () => {
  test("one bun version in CI, the release, the Docker image and @types/bun", () => {
    const pins: { where: string; version: string }[] = [];
    for (const file of [".github/workflows/ci.yml", ".github/workflows/release.yml", ".github/workflows/install-smoke.yml"]) {
      for (const m of read(file).matchAll(/^\s*bun-version:\s*["']?([^"'\s#]+)/gm)) pins.push({ where: file, version: m[1]! });
    }
    for (const m of read("Dockerfile").matchAll(/oven\/bun:(\d+\.\d+\.\d+)/g)) pins.push({ where: "Dockerfile", version: m[1]! });
    const types = JSON.parse(read("package.json")).devDependencies?.["@types/bun"];
    pins.push({ where: "package.json (devDependencies @types/bun)", version: String(types) });

    const count = (where: string) => pins.filter((p) => p.where === where).length;
    expect(count(".github/workflows/ci.yml"), "ci.yml: expected 3 bun-version pins (check, docs, mcpb)").toBe(3);
    expect(count(".github/workflows/release.yml"), "release.yml: expected 1 bun-version pin").toBe(1);
    expect(count(".github/workflows/install-smoke.yml"), "install-smoke.yml: expected 2 bun-version pins (package, bunx)").toBe(2);
    expect(count("Dockerfile"), "Dockerfile: expected 1 oven/bun:<version> image").toBe(1);

    const want = pins.find((p) => p.where === ".github/workflows/ci.yml")!.version;
    const differ = pins.filter((p) => p.version !== want).map((p) => `${p.where} says ${p.version}`);
    expect(differ, `ci.yml pins bun ${want}: set the same version in these files, or change all of them together`).toEqual([]);
  });

  // The same pins from the Dockerfile's side (a docs drift the review of 75cc736, P3, found).
  test("the CI's Bun is the Docker image's", () => {
    const docker = /oven\/bun:([\d.]+)/.exec(read("Dockerfile"))?.[1];
    for (const p of [".github/workflows/ci.yml", ".github/workflows/release.yml"])
      for (const [, v] of read(p).matchAll(/bun-version: ([\d.]+)/g)) expect([p, v]).toEqual([p, docker]);
  });

  test("every file in test/timings.json exists (a test file it does not list is fine)", () => {
    const files = Object.keys(JSON.parse(read("test/timings.json")).files ?? {});
    expect(files.length).toBeGreaterThan(0);
    const stale = files.filter((f) => !existsSync(join(root, f)));
    expect(stale, "test/timings.json names test files that do not exist: remove these keys or rename them to the file's new path").toEqual([]);
  });

  test("the publishing job installs npm at an exact version", () => {
    const release = readFileSync(join(root, ".github", "workflows", "release.yml"), "utf8");
    const installs = [...release.matchAll(/npm install -g npm@(\S+)/g)].map((m) => m[1]);
    expect(installs.length).toBeGreaterThan(0);
    for (const v of installs) expect(v).toMatch(/^\d+\.\d+\.\d+$/);
  });
});
