import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setupCommand } from "../../src/cli/setup.js";

// Its own HOME and project folder, no command on PATH: nothing here touches the real home or runs a real `claude`.
let root: string;
let home: string;
let cwd: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sap-setup-exit-"));
  home = join(root, "home");
  cwd = join(root, "proj");
  mkdirSync(home, { recursive: true });
  mkdirSync(cwd, { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

async function run(args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await setupCommand(args, { out: (l) => out.push(l), err: (l) => err.push(l), tty: false, home, env: {}, platform: "linux", options: { cwd, onPath: () => false } });
  return { code, out, err };
}

test("setup exits 1 when an agent it was asked to set up failed, so a script sees it", async () => {
  // Claude Code without its `claude` command: its server cannot be added.
  const r = await run(["--agent", "claude-code", "--no-skills"]);
  expect(r.out.join("\n")).toContain("no claude command");
  expect(r.code).toBe(1);
});

test("setup exits 0 when every agent was set up", async () => {
  mkdirSync(join(home, ".codex"), { recursive: true });
  const r = await run(["--agent", "codex", "--no-skills"]);
  expect(r.code).toBe(0);
});

test("a usage error goes to stderr, exit 2", async () => {
  for (const args of [["--bogus"], ["--agent", "nope"]]) {
    const r = await run(args);
    expect(r.code).toBe(2);
    expect(r.out).toEqual([]);
    expect(r.err.join("\n")).toMatch(/Unknown option|nope/);
  }
});
